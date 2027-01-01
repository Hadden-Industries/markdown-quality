# SPDX-License-Identifier: AGPL-3.0-only
"""Authenticate the provenance inputs allowed by D5 before any Linux observation."""

from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shlex
import shutil
import subprocess
import sys
from uuid import UUID


WINDOWS = "windows-x64"
UBUNTU = "ubuntu-26.04-x64"
LANES = (WINDOWS, UBUNTU)
NODE_SUPPORT = json.loads((Path(__file__).resolve().parents[1] / "assets/node-support.json").read_bytes())
REFERENCE_NODE = "v" + NODE_SUPPORT["reference"]
HEX_DIGEST = re.compile(r"[0-9a-f]{64}")
VIRTUALBOX = "windows-virtualbox-vtx"
GITHUB = "github-hosted-ubuntu-26.04"
HOSTED_ENV = (
    "GITHUB_ACTIONS", "GITHUB_SERVER_URL", "GITHUB_REPOSITORY", "GITHUB_RUN_ID",
    "GITHUB_RUN_ATTEMPT", "GITHUB_SHA", "RUNNER_ENVIRONMENT", "RUNNER_OS",
    "RUNNER_ARCH", "RUNNER_NAME", "ImageVersion",
)
UUID_PATTERN = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
VBOX_TIME = r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z"
VBOX_LINE = r"^\d+:\d{2}:\d{2}\.\d+[ \t]+"
EMULATOR = re.compile(r"\b(?:TCG|QEMU)\b|software[- ]emulat", re.I)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def lane_for(system, machine):
    require(machine.lower() in ("amd64", "x86_64"), "Qualification requires an AMD64 host")
    require(system in ("win32", "linux"), "Unsupported qualification operating system")
    return WINDOWS if system == "win32" else UBUNTU


def pinned_bytes(path, expected, limit=64 * 1024 * 1024):
    require(isinstance(expected, str) and HEX_DIGEST.fullmatch(expected),
            f"Missing or invalid independently admitted SHA-256 for {path.name}")
    require(path.is_file() and not path.is_symlink() and not path.is_junction(),
            f"Expected an original regular evidence file: {path.name}")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    require(len(data) <= limit and hashlib.sha256(data).hexdigest() == expected,
            f"Evidence digest differs: {path.name}")
    return data


def assignments(text, names):
    fields = {}
    for line in text.splitlines():
        key, separator, value = line.partition("=")
        if separator and key in names:
            require(key not in fields, f"Duplicate provenance attribute: {key}")
            words = shlex.split(value)
            require(len(words) == 1, f"Malformed provenance attribute: {key}")
            fields[key] = words[0]
    return fields


def validate_ubuntu_facts(facts):
    require(lane_for(facts["system"], facts["architecture"]) == UBUNTU, "Ubuntu AMD64 is required")
    require(assignments(facts["osRelease"], {"ID", "VERSION_ID"}) == {"ID": "ubuntu", "VERSION_ID": "26.04"},
            "The process must execute inside Ubuntu 26.04")
    glibc = re.fullmatch(r"glibc (\d+)\.(\d+)(?:\.\d+)?", facts["glibc"])
    require(glibc and tuple(map(int, glibc.groups())) >= (2, 39), "Reference Ubuntu requires glibc 2.39 or later")
    require(re.fullmatch(r"\d+\.\d+\.\d+[\w.+-]*", facts["kernel"]), "Missing running Linux kernel identity")
    require(facts["container"] == "none", "A VM-backed guest is required for Ubuntu qualification")
    require(facts["virtualization"] in ("oracle", "microsoft", "amazon"),
            "Missing admitted hardware virtualization; software-emulated guests are ineligible")
    require(facts["cpuVendor"] in ("GenuineIntel", "AuthenticAMD")
            and facts["cpuModel"] and not EMULATOR.search(facts["cpuModel"])
            and {"lm", "sse2"}.issubset(facts["cpuFlags"]), "Missing hardware AMD64 CPU evidence")
    require(type(facts["logicalProcessors"]) is int and facts["logicalProcessors"] > 0
            and type(facts["memoryBytes"]) is int and facts["memoryBytes"] > 0,
            "Missing guest vCPU or RAM allocation")


def virtualbox_launch(log, machine, boot, facts):
    # The UUID in the root CFGM dump is a little-endian VBox RTUUID.
    section_header = VBOX_LINE + r"\[/[^\]\r\n]*\] \(level \d+\)"
    sections = re.findall(VBOX_LINE + r"\[/\] \(level 0\)(.*?)(?:" + section_header + r"|\Z)",
                          log, re.M | re.S)
    logged_uuids = re.findall(
        VBOX_LINE + r'UUID[ \t]+<bytes>[ \t]+=[ \t]+"((?:[0-9a-f]{2} ){15}[0-9a-f]{2})" \(cb=16\)\r?$',
        sections[0] if len(sections) == 1 else "", re.I | re.M,
    )
    require(len(logged_uuids) == 1 and bytes.fromhex(logged_uuids[0]) == UUID(machine["hardwareuuid"]).bytes_le,
            "VirtualBox log belongs to another clone or lacks its original root UUID")
    opened = re.findall(VBOX_LINE + r"Log opened (" + VBOX_TIME + r")\r?$", log, re.M)
    running = re.findall(
        r"^(\d+):(\d{2}):(\d{2}\.\d+)[ \t]+Console: Machine state changed to 'Running'\r?$",
        log, re.M,
    )
    require(len(opened) == 1 and len(running) == 1 and re.fullmatch(VBOX_TIME, machine.get("VMStateChangeTime", "")),
            "VirtualBox evidence must identify one uninterrupted running instance")
    start = datetime.fromisoformat(opened[0]).timestamp()
    hours, minutes, seconds = running[0]
    running_at = start + 3600 * int(hours) + 60 * int(minutes) + float(seconds)
    state_change = datetime.fromisoformat(machine["VMStateChangeTime"]).timestamp()
    require(abs(running_at - state_change) <= 5,
            "VirtualBox log and machine record belong to different launches")
    require(isinstance(boot, dict) and UUID_PATTERN.fullmatch(boot.get("id", ""))
            and type(boot.get("epoch")) is int and boot["id"] == facts.get("bootId")
            and boot["epoch"] == facts.get("bootEpoch") and boot.get("logOpened") == opened[0]
            and start - 2 <= boot["epoch"] <= start + 600,
            "VirtualBox log belongs to a different guest boot")
    return {"bootId": boot["id"], "bootEpoch": boot["epoch"], "logOpened": opened[0]}


def validate_virtualbox(facts, receipt, originals):
    require(facts["virtualization"] == "oracle", "VirtualBox receipt does not match the running guest")
    log = originals["VBox.log"].decode("utf-8")
    machine = assignments(originals["machine.txt"].decode("utf-8"),
                          {"UUID", "hardwareuuid", "VMState", "VMStateChangeTime", "cpus", "memory"})
    require(re.search(r"\bOS Product:\s+Windows\b", log)
            and re.search(r"\bHM: Using VT-x implementation\b", log)
            and not EMULATOR.search(log)
            and not re.search(r"\b(?:fall(?:ing)? back to NEM|NEM:\s+NEMR3Init:.*(?:active|successful))\b", log, re.I),
            "VirtualBox log does not prove active Windows VT-x acceleration")
    require(UUID_PATTERN.fullmatch(receipt["vmUuid"])
            and machine.get("UUID", "").lower() == receipt["vmUuid"]
            and machine.get("hardwareuuid", "").lower() == receipt["vmUuid"]
            and machine.get("VMState") == "running",
            "VirtualBox VM must be running with a clone-specific VM and hardware UUID")
    launch = virtualbox_launch(log, machine, receipt.get("boot"), facts)
    require(HEX_DIGEST.fullmatch(receipt["baseImageSha256"]) and receipt["linkedClone"] is True,
            "Missing pinned base image and linked clone provenance")
    ssh = receipt["ssh"]
    require(ssh["endpoint"] in ("127.0.0.1", "::1") and ssh["strictHostKeyChecking"] is True
            and HEX_DIGEST.fullmatch(ssh["guestKeySha256"])
            and ssh["guestKeySha256"] == facts["guestKeySha256"]
            and len(ssh["guestConnection"].split()) == 4 and ssh["guestConnection"] == facts["sshConnection"],
            "Missing authenticated host-local SSH binding to the measured guest")
    memory = int(machine["memory"]) * 1024 * 1024
    require(int(machine["cpus"]) == facts["logicalProcessors"] and 0 < facts["memoryBytes"] <= memory,
            "Guest CPU or RAM differs from the admitted VirtualBox configuration")
    return {"acceleration": "VT-x", "vmUuid": receipt["vmUuid"],
            "baseImageSha256": receipt["baseImageSha256"], "assignedMemoryBytes": memory, **launch}


def validate_github(facts, receipt, originals):
    require(facts["virtualization"] in ("microsoft", "amazon"), "Hosted Ubuntu hardware platform was not observed")
    context = facts["runner"]
    require(all(context.get(key) for key in HOSTED_ENV), "Missing GitHub runner context")
    require(context["GITHUB_ACTIONS"] == "true" and context["GITHUB_SERVER_URL"] == "https://github.com"
            and context["RUNNER_ENVIRONMENT"] == "github-hosted" and context["RUNNER_OS"] == "Linux"
            and context["RUNNER_ARCH"] == "X64", "A dedicated GitHub-hosted Linux X64 runner is required")
    run_url = (f"https://api.github.com/repos/{context['GITHUB_REPOSITORY']}/actions/runs/"
               f"{context['GITHUB_RUN_ID']}")
    require(receipt["runAttemptJobsUrl"] == f"{run_url}/attempts/{context['GITHUB_RUN_ATTEMPT']}/jobs",
            "Origin does not identify this GitHub run attempt")
    jobs = json.loads(originals["jobs.json"])["jobs"]
    matches = [job for job in jobs if job["runner_name"] == context["RUNNER_NAME"]
               and job["labels"] == ["ubuntu-26.04"]]
    require(len(matches) == 1, "Missing a unique dedicated Ubuntu 26.04 runner in the original job records")
    job = matches[0]
    require(str(job.get("run_attempt")) == context["GITHUB_RUN_ATTEMPT"],
            "Hosted job original belongs to a different GitHub run attempt")
    require(str(job["run_id"]) == context["GITHUB_RUN_ID"] and job["head_sha"] == context["GITHUB_SHA"]
            and job["run_url"] == run_url
            and job["url"] == f"https://api.github.com/repos/{context['GITHUB_REPOSITORY']}/actions/jobs/{job['id']}",
            "Hosted job original does not identify this dedicated Ubuntu 26.04 run")
    image = json.loads(originals["image.json"])
    version = context["ImageVersion"]
    tag = image["tag_name"]
    require(re.fullmatch(r"\d{8}\.\d+\.\d+", version)
            and tag == "ubuntu26/" + version.rsplit(".", 1)[0]
            and image["html_url"] == f"https://github.com/actions/runner-images/releases/tag/{tag}"
            and re.search(rf"Image Version:\s*{re.escape(version)}(?:\s|$)", image["body"]),
            "Ubuntu image version is missing its attributable runner-images release")
    return {"acceleration": facts["virtualization"], "jobUrl": job["url"],
            "imageUrl": image["html_url"], "imageVersion": version, "runAttempt": job["run_attempt"]}


def ubuntu_provenance(root, expected_sha256, facts):
    """Check original provider records against an independently supplied receipt digest."""
    validate_ubuntu_facts(facts)
    require(root is not None, "Ubuntu hardware provenance originals are required")
    receipt = json.loads(pinned_bytes(root / "provenance.json", expected_sha256))
    require(receipt["schemaVersion"] == 1, "Unsupported Ubuntu provenance receipt version")
    provider = receipt["provider"]
    originals = receipt["originals"]
    required = {VIRTUALBOX: {"VBox.log", "machine.txt"}, GITHUB: {"jobs.json", "image.json"}}
    require(provider in required and set(originals) == required[provider],
            "Unrecognized or incomplete Ubuntu provider evidence")
    verified = {name: pinned_bytes(root / name, digest) for name, digest in originals.items()}
    platform_identity = (validate_virtualbox(facts, receipt, verified) if provider == VIRTUALBOX
                         else validate_github(facts, receipt, verified))
    return {"provider": provider, "provenanceSha256": expected_sha256, **platform_identity}


def actual_host_facts():
    lane = lane_for(sys.platform, platform.machine())
    facts = {"system": sys.platform, "architecture": platform.machine(), "os": platform.platform(),
             "logicalProcessors": os.cpu_count()}
    if lane == WINDOWS:
        return {**facts, "cpuModel": os.environ.get("PROCESSOR_IDENTIFIER")}
    detector = shutil.which("systemd-detect-virt")
    require(detector and Path(detector).resolve().is_relative_to("/usr"),
            "Ubuntu virtualization facts require the host systemd detector")

    def detect(option):
        ran = subprocess.run([detector, option], text=True, capture_output=True, timeout=10)
        require(ran.returncode in (0, 1) and ran.stdout.strip(), "Cannot detect Ubuntu execution environment")
        return ran.stdout.strip()

    cpu = Path("/proc/cpuinfo").read_text(encoding="utf-8").split("\n\n", 1)[0]
    cpu_fields = {key.strip(): value.strip()
                  for line in cpu.splitlines() if ":" in line
                  for key, value in [line.split(":", 1)]}
    memory = Path("/proc/meminfo").read_text(encoding="utf-8")
    mem_total = re.search(r"^MemTotal:\s+(\d+) kB$", memory, re.M)
    require(mem_total, "Cannot read Ubuntu guest memory")
    virtualization = detect("--vm")
    facts.update(osRelease=Path("/etc/os-release").read_text(encoding="utf-8"),
                 kernel=platform.release(), glibc=os.confstr("CS_GNU_LIBC_VERSION"),
                 cpuModel=cpu_fields["model name"], cpuVendor=cpu_fields["vendor_id"],
                 cpuFlags=cpu_fields["flags"].split(), virtualization=virtualization,
                 container=detect("--container"), logicalProcessors=len(os.sched_getaffinity(0)),
                 memoryBytes=int(mem_total.group(1)) * 1024)
    if virtualization == "oracle":
        host_key = Path("/etc/ssh/ssh_host_ed25519_key.pub").read_bytes().split()
        require(len(host_key) >= 2 and host_key[0] == b"ssh-ed25519", "Missing guest SSH host public key")
        boot_id = Path("/proc/sys/kernel/random/boot_id").read_text(encoding="utf-8").strip()
        boot_epoch = re.search(r"^btime (\d+)$", Path("/proc/stat").read_text(encoding="utf-8"), re.M)
        require(UUID_PATTERN.fullmatch(boot_id) and boot_epoch, "Missing current VirtualBox guest boot identity")
        facts.update(guestKeySha256=hashlib.sha256(b" ".join(host_key[:2])).hexdigest(),
                     sshConnection=os.environ.get("SSH_CONNECTION"), bootId=boot_id,
                     bootEpoch=int(boot_epoch.group(1)))
    else:
        facts["runner"] = {key: os.environ.get(key) for key in HOSTED_ENV}
    return facts
