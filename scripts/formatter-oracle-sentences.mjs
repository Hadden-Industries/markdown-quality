// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic SDK examples and manually specified sentence outputs from the
// 2316964 acceptance set (233 rows, 232 distinct inputs) and the 22 review
// observations in the sentence ownership replan. No engine output is loaded.
// sdk/title-control is identical to sdk/initial-after-title.
// Pairing reuses the expected bytes as the authored control, including EOL.
function sentence(id, input, output) {
  return { stage: "sentence", id, input, expected: { output } };
}

function pair(id, input, output) {
  return [
    sentence(id, input, output),
    sentence(id + "-authored", output, output),
  ];
}

function unchanged(id, input) {
  return sentence(id, input, input);
}

export const sentenceExamples = [
  // sdk
  unchanged(
    "sdk/title-initial",
    "Read 'The Sun'[<sup>t</sup>](./). Next. Last.\n",
  ),
  sentence(
    "sdk/linked-ending",
    "She said 'I'[m<wbr>](./) ready.' Next.\n",
    "She said 'I'[m<wbr>](./) ready.'\nNext.\n",
  ),
  unchanged(
    "sdk/linked-ending-separated",
    "She said 'I'[m<wbr>](./) ready.'\nNext.\n",
  ),
  unchanged(
    "sdk/paired-quote",
    "He said '*Wait!*'[I<wbr>](./) will!'' Next. Last.\n",
  ),
  sentence(
    "sdk/word-ending",
    "She said 'I [can<wbr>](./)'[t<wbr>](./) go.' Next.\n",
    "She said 'I [can<wbr>](./)'[t<wbr>](./) go.'\nNext.\n",
  ),
  sentence(
    "sdk/emphasized-name",
    "She said 'I met D'[A<wbr>](./)<em>ngelo</em>. He waved.' Next.\n",
    "She said 'I met D'[A<wbr>](./)<em>ngelo</em>. He waved.'\nNext.\n",
  ),
  sentence(
    "sdk/ordinary",
    "She said 'I'm ready.' Next.\n",
    "She said 'I'm ready.'\nNext.\n",
  ),
  sentence(
    "sdk/simple-link",
    "She said 'I'[m](./) ready.' Next.\n",
    "She said 'I'[m](./) ready.'\nNext.\n",
  ),
  sentence(
    "sdk/first-tag",
    "She said 'I'[<wbr>m](./) ready.' Next.\n",
    "She said 'I'[<wbr>m](./) ready.'\nNext.\n",
  ),
  sentence(
    "sdk/plain-host",
    "She said 'I [can](./)'[t](./) go.' Next.\n",
    "She said 'I [can](./)'[t](./) go.'\nNext.\n",
  ),
  sentence(
    "sdk/leading-tag",
    "She said 'I [<wbr>can](./)'[<wbr>t](./) go.' Next.\n",
    "She said 'I [<wbr>can](./)'[<wbr>t](./) go.'\nNext.\n",
  ),
  sentence(
    "sdk/no-name-emphasis",
    "She said 'I met D'[A<wbr>](./)ngelo. He waved.' Next.\n",
    "She said 'I met D'[A<wbr>](./)ngelo. He waved.'\nNext.\n",
  ),
  sentence(
    "sdk/simple-name",
    "She said 'I met D'[A](./)ngelo. He waved.' Next.\n",
    "She said 'I met D'[A](./)ngelo. He waved.'\nNext.\n",
  ),
  sentence(
    "sdk/numeric",
    "She wrote 'See map'[1](./) for details. Next.\n",
    "She wrote 'See map'[1](./) for details.\nNext.\n",
  ),
  sentence(
    "sdk/independent-initial",
    "She wrote 'See map'[Q](./) for details. Next.\n",
    "She wrote 'See map'[Q](./) for details.\nNext.\n",
  ),
  sentence(
    "sdk/opaque-image",
    "She wrote 'See map'[Q](./) ![Hidden](https://example.com/image.jpg). Next.\n",
    "She wrote 'See map'[Q](./) ![Hidden](https://example.com/image.jpg).\nNext.\n",
  ),
  unchanged("sdk/hard-break", "She said 'I'[m](./) ready.'\\\nNext.\n"),
  unchanged("sdk/code", "```\nShe said 'I'[m<wbr>](./) ready.' Next.\n```\n"),
  sentence(
    "sdk/initial-after-title",
    "The film 'Up'[M](./) won. Next. Last.\n",
    "The film 'Up'[M](./) won.\nNext.\nLast.\n",
  ),
  sentence(
    "sdk/html-continuation",
    "He wrote '*Yes.*'[s](./)<em>ource</em> and left. Next.\n",
    "He wrote '*Yes.*'[s](./)<em>ource</em> and left.\nNext.\n",
  ),
  sentence(
    "sdk/opaque-break",
    "Read 'Example'[Q](./)[<wbr>](./)today. Next.\n",
    "Read 'Example'[Q](./)[<wbr>](./)today.\nNext.\n",
  ),
  sentence(
    "sdk/plain-continuation",
    "He wrote '*Yes.*'[s](./)ource and left. Next.\n",
    "He wrote '*Yes.*'[s](./)ource and left.\nNext.\n",
  ),
  sentence(
    "sdk/opaque-empty",
    "Read 'Example'[Q](./)[](./)today. Next.\n",
    "Read 'Example'[Q](./)[](./)today.\nNext.\n",
  ),
  sentence(
    "sdk/emphasized-speech",
    "She said 'I'[m](./) *ready.*' Next. Last.\n",
    "She said 'I'[m](./) *ready.*'\nNext.\nLast.\n",
  ),
  sentence(
    "sdk/multi-speech",
    "She said 'I'[m](./) ready. Are you?' Next.\n",
    "She said 'I'[m](./) ready. Are you?'\nNext.\n",
  ),
  sentence(
    "sdk/closing-tag",
    "He wrote '*Yes.*'[r](./)<em>e</em>f and left. Next. Last.\n",
    "He wrote '*Yes.*'[r](./)<em>e</em>f and left.\nNext.\nLast.\n",
  ),
  sentence(
    "sdk/emphasized-control",
    "She said 'I'm *ready.*' Next. Last.\n",
    "She said 'I'm *ready.*'\nNext.\nLast.\n",
  ),
  sentence(
    "sdk/text-control",
    "He wrote '*Yes.*'[r](./)ef and left. Next. Last.\n",
    "He wrote '*Yes.*'[r](./)ef and left.\nNext.\nLast.\n",
  ),
  sentence(
    "sdk/full-control",
    "He wrote '*Yes.*'[r](./)<em>ef</em> and left. Next. Last.\n",
    "He wrote '*Yes.*'[r](./)<em>ef</em> and left.\nNext.\nLast.\n",
  ),
  ...pair(
    "sdk/s",
    "She said 'He'[s](./) ready.' Next.\n",
    "She said 'He'[s](./) ready.'\nNext.\n",
  ),
  ...pair(
    "sdk/d",
    "She said 'I'[d](./) go.' Next.\n",
    "She said 'I'[d](./) go.'\nNext.\n",
  ),
  ...pair(
    "sdk/taxi",
    "The film 'Taxi'[M](./) won. Next. Last.\n",
    "The film 'Taxi'[M](./) won.\nNext.\nLast.\n",
  ),
  ...pair(
    "sdk/anchor",
    "Read 'Example'[Q](./)<a href=\"./\"></a>today. Next. Last.\n",
    "Read 'Example'[Q](./)<a href=\"./\"></a>today.\nNext.\nLast.\n",
  ),
  sentence(
    "sdk/s-control",
    "She said 'He's ready.' Next.\n",
    "She said 'He's ready.'\nNext.\n",
  ),
  sentence(
    "sdk/d-control",
    "She said 'I'd go.' Next.\n",
    "She said 'I'd go.'\nNext.\n",
  ),
  sentence(
    "sdk/anchor-control",
    "Read 'Example'[Q](./)[](./)today. Next. Last.\n",
    "Read 'Example'[Q](./)[](./)today.\nNext.\nLast.\n",
  ),

  // verdict-examples
  ...pair(
    "verdict-examples/dialogue",
    "'I'[m](./) ready. Come too,' she said. Next.\n",
    "'I'[m](./) ready. Come too,' she said.\nNext.\n",
  ),
  ...pair(
    "verdict-examples/curly",
    "‘She said 'I'[m](./) meeting D’Angelo.'’ Next.\n",
    "‘She said 'I'[m](./) meeting D’Angelo.'’\nNext.\n",
  ),
  ...pair(
    "verdict-examples/attachment",
    "She said 'I'[m](./) *ready.*'[ref](./) and left. Next.\n",
    "She said 'I'[m](./) *ready.*'[ref](./) and left.\nNext.\n",
  ),
  ...pair(
    "verdict-examples/opaque",
    "She said 'I[](./)'[m](./) ready.' Next.\n",
    "She said 'I[](./)'[m](./) ready.'\nNext.\n",
  ),
  ...pair(
    "verdict-examples/nested",
    "The film 'Up'[s](./) won. She read 'The users' guide' aloud.\n",
    "The film 'Up'[s](./) won.\nShe read 'The users' guide' aloud.\n",
  ),
  ...pair(
    "verdict-examples/spaced",
    "The film 'Up'[s](./) won. The <em>users'</em> guide changed.\n",
    "The film 'Up'[s](./) won.\nThe <em>users'</em> guide changed.\n",
  ),
  ...pair(
    "verdict-examples/fresh",
    "The film 'Up'[s](./) won. Use <kbd>''</kbd>.\n",
    "The film 'Up'[s](./) won.\nUse <kbd>''</kbd>.\n",
  ),

  // frame-examples
  ...pair(
    "frame-examples/enclosing",
    "She said 'I'[m](./) sure \"The film 'Up'[s](./) won\" is correct.' Next.\n",
    "She said 'I'[m](./) sure \"The film 'Up'[s](./) won\" is correct.'\nNext.\n",
  ),
  ...pair(
    "frame-examples/tagged",
    "'I'[m](./) ready. Come too,<span>'</span> she said. Next.\n",
    "'I'[m](./) ready. Come too,<span>'</span> she said.\nNext.\n",
  ),
  ...pair(
    "frame-examples/assignment",
    "The film 'Up'[s](./) won. Set name=' ' for a space. Next.\n",
    "The film 'Up'[s](./) won.\nSet name=' ' for a space.\nNext.\n",
  ),
  ...pair(
    "frame-examples/paired",
    "The film 'Up'[s](./) won. He said '*Wait!*'I see. Maybe later…'' and left.\n",
    "The film 'Up'[s](./) won.\nHe said '*Wait!*'I see. Maybe later…'' and left.\n",
  ),
  ...pair(
    "frame-examples/identifier",
    "She said 'I'[m](./) ready. Use IPv6' and left. Next.\n",
    "She said 'I'[m](./) ready. Use IPv6' and left.\nNext.\n",
  ),
  ...pair(
    "frame-examples/plural",
    "The film 'Up'[s](./) won. The users' [API](./) keys expired.\n",
    "The film 'Up'[s](./) won.\nThe users' [API](./) keys expired.\n",
  ),

  // guard
  ...pair(
    "guard/math",
    "Select 'C++' as the language. Click 'Save'.\n",
    "Select 'C++' as the language.\nClick 'Save'.\n",
  ),
  ...pair(
    "guard/escaped",
    "She said 'I\\'[m](./) ready.' Next.\n",
    "She said 'I\\'[m](./) ready.'\nNext.\n",
  ),
  ...pair(
    "guard/doubles",
    '"He said \'I\'[m](./) ready to say "hi".\'" Next.\n',
    '"He said \'I\'[m](./) ready to say "hi".\'"\nNext.\n',
  ),
  ...pair(
    "guard/value",
    "She said 'I'[m](./) ready. Set name=' ', then save.' Next.\n",
    "She said 'I'[m](./) ready. Set name=' ', then save.'\nNext.\n",
  ),
  ...pair(
    "guard/label",
    "The film 'Up'[s](./) won. The users'[ guide](./) changed.\n",
    "The film 'Up'[s](./) won.\nThe users'[ guide](./) changed.\n",
  ),
  ...pair(
    "guard/entity",
    "The film 'Up'[s](./) won. The users'[&#32;guide](./) changed.\n",
    "The film 'Up'[s](./) won.\nThe users'[&#32;guide](./) changed.\n",
  ),
  unchanged(
    "guard/closing",
    "When she said <span>'I'[m](./) ready. Call Chris'</span> I nodded.\n",
  ),
  ...pair(
    "guard/nested-value",
    "The film 'Up'[s](./) won. He said '*Wait!*'Use name='' for blank.'' and left.\n",
    "The film 'Up'[s](./) won.\nHe said '*Wait!*'Use name='' for blank.'' and left.\n",
  ),
  ...pair(
    "guard/keys",
    "The film 'Up'[s](./) won. Press <kbd>Ctrl</kbd><kbd>'?'</kbd> to continue.\n",
    "The film 'Up'[s](./) won.\nPress <kbd>Ctrl</kbd><kbd>'?'</kbd> to continue.\n",
  ),

  // stability
  ...pair(
    "stability/soft",
    "She said 'Set name='New\nYork'.' Next.\n",
    "She said 'Set name='New York'.'\nNext.\n",
  ),
  ...pair(
    "stability/continuation",
    "Set message='I'[m](./) ready. Call me.' Next.\n",
    "Set message='I'[m](./) ready. Call me.'\nNext.\n",
  ),
  ...pair(
    "stability/inline",
    "She said 'Use name='A<wbr>lice'. Then save.' Next.\n",
    "She said 'Use name='A<wbr>lice'. Then save.'\nNext.\n",
  ),
  ...pair(
    "stability/opaque-escape",
    "Read[](./)\\'T-shirt or jacket?' Next.\n",
    "Read[](./)\\'T-shirt or jacket?'\nNext.\n",
  ),
  ...pair(
    "stability/wrapped-close",
    "When she said 'I'[m](./) ready. Call me<span>'</span>, I nodded. Next.\n",
    "When she said 'I'[m](./) ready. Call me<span>'</span>, I nodded.\nNext.\n",
  ),
  ...pair(
    "stability/padded",
    "She said 'I'[m](./) ready. Enter ' ' for a blank.' Next.\n",
    "She said 'I'[m](./) ready. Enter ' ' for a blank.'\nNext.\n",
  ),
  ...pair(
    "stability/escaped-value",
    "She said 'Set title='\\'Hello\\''. Then save.' Next.\n",
    "She said 'Set title='\\'Hello\\''. Then save.'\nNext.\n",
  ),
  ...pair(
    "stability/padded-frame",
    "She said 'I'[m](./) sure \"The film 'Up'[s](./) won \" is correct.' Next.\n",
    "She said 'I'[m](./) sure \"The film 'Up'[s](./) won \" is correct.'\nNext.\n",
  ),

  // edges
  ...pair(
    "edges/inner-escape",
    "Set text='Say \\'Hi\\'.' Next.\n",
    "Set text='Say \\'Hi\\'.'\nNext.\n",
  ),
  ...pair(
    "edges/equals",
    "Type '='. Then use x='y'.\n",
    "Type '='.\nThen use x='y'.\n",
  ),
  ...pair(
    "edges/annotation",
    "Set debug='true'[see docs](./). Restart. Retry.\n",
    "Set debug='true'[see docs](./).\nRestart.\nRetry.\n",
  ),
  ...pair(
    "edges/path",
    "She said 'I'[m](./) ready. Set path='\\./'. Then save.' Next.\n",
    "She said 'I'[m](./) ready. Set path='\\./'. Then save.'\nNext.\n",
  ),
  ...pair(
    "edges/nested-mark",
    '"He said \'I\'[m](./) ready to say "*hi*".\'" Next.\n',
    '"He said \'I\'[m](./) ready to say "*hi*".\'"\nNext.\n',
  ),
  ...pair(
    "edges/key",
    "The film 'Up'[s](./) won. Press Ctrl+<kbd>'<em>X</em>'</kbd> now.\n",
    "The film 'Up'[s](./) won.\nPress Ctrl+<kbd>'<em>X</em>'</kbd> now.\n",
  ),
  ...pair(
    "edges/comma",
    "The film 'Up'[s](./) won. She said 'Enter ',' for a comma.' Next.\n",
    "The film 'Up'[s](./) won.\nShe said 'Enter ',' for a comma.'\nNext.\n",
  ),

  // boundaries
  sentence(
    "boundaries/equals-value",
    "Set sep='='. Then press '+'.\n",
    "Set sep='='.\nThen press '+'.\n",
  ),
  unchanged(
    "boundaries/equals-value-other-layout",
    "Set sep='='.\nThen press '+'.\n",
  ),
  unchanged(
    "boundaries/word-and-reference",
    "Set message='I met D'[A](./)ngelo. He waved'[see docs](./).\n",
  ),
  unchanged(
    "boundaries/word-and-reference-other-layout",
    "Set message='I met D'[A](./)ngelo.\nHe waved'[see docs](./).\n",
  ),
  sentence(
    "boundaries/wrapper-stop",
    "She said 'I'[m](./) ready. Call me<span>'</span>. Next.\n",
    "She said 'I'[m](./) ready. Call me<span>'</span>.\nNext.\n",
  ),
  unchanged(
    "boundaries/wrapper-stop-other-layout",
    "She said 'I'[m](./) ready. Call me<span>'</span>.\nNext.\n",
  ),
  sentence(
    "boundaries/separator",
    "The film 'Up'[s](./) won. Join names with last+', '+first.\n",
    "The film 'Up'[s](./) won.\nJoin names with last+', '+first.\n",
  ),
  unchanged(
    "boundaries/separator-other-layout",
    "The film 'Up'[s](./) won.\nJoin names with last+', '+first.\n",
  ),
  sentence(
    "boundaries/quoted-link",
    "The film 'Up'[s](./) won. She said 'Select '[1](./)' to continue.' Next.\n",
    "The film 'Up'[s](./) won.\nShe said 'Select '[1](./)' to continue.'\nNext.\n",
  ),
  unchanged(
    "boundaries/quoted-link-other-layout",
    "The film 'Up'[s](./) won.\nShe said 'Select '[1](./)' to continue.'\nNext.\n",
  ),

  // structural
  ...pair(
    "structural/operand",
    "She said 'Set **name**='Alice'. Then save.' Next.\n",
    "She said 'Set **name**='Alice'. Then save.'\nNext.\n",
  ),
  ...pair(
    "structural/later",
    "Set debug='true'[see docs](./). Set sep=','. Next.\n",
    "Set debug='true'[see docs](./).\nSet sep=','.\nNext.\n",
  ),
  ...pair(
    "structural/code-agreement",
    "'I'[m](./) ready. Wait—' `... \ntext` 'No.' Next.\n",
    "'I'[m](./) ready. Wait—' `... \ntext` 'No.'\nNext.\n",
  ),
  ...pair(
    "structural/comma-after",
    "When she said 'I'[m](./) ready. The rate is 5%', I nodded. Next.\n",
    "When she said 'I'[m](./) ready. The rate is 5%', I nodded.\nNext.\n",
  ),
  ...pair(
    "structural/fresh-start",
    "'I'[m](./) ready. Wait—' 'No.' Next.\n",
    "'I'[m](./) ready. Wait—' 'No.'\nNext.\n",
  ),
  ...pair(
    "structural/padded-annotation",
    "Set msg='I'[m](./) ready. Call me '[see docs](./). Next.\n",
    "Set msg='I'[m](./) ready. Call me '[see docs](./).\nNext.\n",
  ),
  ...pair(
    "structural/contraction",
    "Set debug='true'[s](./). It won'[t](./) help.\n",
    "Set debug='true'[s](./).\nIt won'[t](./) help.\n",
  ),
  ...pair(
    "structural/file",
    "The film 'Up'[s](./) won. Use file+'.md'.\n",
    "The film 'Up'[s](./) won.\nUse file+'.md'.\n",
  ),
  ...pair(
    "structural/citation",
    "'I'[m](./) ready. Come too,' [1](./) she said. Next.\n",
    "'I'[m](./) ready. Come too,' [1](./) she said.\nNext.\n",
  ),
  ...pair(
    "structural/escaped-child",
    "The film 'Up'[s](./) won. She said \\'I\\'[m](./) ready. Call me.\\' Next.\n",
    "The film 'Up'[s](./) won.\nShe said \\'I\\'[m](./) ready. Call me.\\'\nNext.\n",
  ),
  ...pair(
    "structural/wrapped-pair",
    "The film 'Up'[s](./) won. Use last+<span>'</span>,<span>'</span>+first.\n",
    "The film 'Up'[s](./) won.\nUse last+<span>'</span>,<span>'</span>+first.\n",
  ),

  // pairs
  ...pair(
    "pairs/label-after",
    "Set debug='true'[see docs](./). Click '[Save](./)'.\n",
    "Set debug='true'[see docs](./).\nClick '[Save](./)'.\n",
  ),
  ...pair(
    "pairs/joined-label",
    "Set debug='true'[s<wbr>ource](./). Restart.\n",
    "Set debug='true'[s<wbr>ource](./).\nRestart.\n",
  ),
  ...pair(
    "pairs/spaced-label",
    "Set mode='auto'[D. Smith](./). Restart.\n",
    "Set mode='auto'[D. Smith](./).\nRestart.\n",
  ),
  ...pair(
    "pairs/key-no-value",
    "She said 'I'[m](./) ready. Type **key**='. Next.\n",
    "She said 'I'[m](./) ready. Type **key**='.\nNext.\n",
  ),
  ...pair(
    "pairs/key-in-value",
    "Set msg='I'[m](./) ready. Type key='. Next.\n",
    "Set msg='I'[m](./) ready. Type key='.\nNext.\n",
  ),
  ...pair(
    "pairs/contraction-after",
    "He said 'I'[m](./) fluent. I write C++' but I don't believe him. Next.\n",
    "He said 'I'[m](./) fluent. I write C++' but I don't believe him.\nNext.\n",
  ),
  ...pair(
    "pairs/empty-key",
    "Use '**+**=' to update users' scores. Next.\n",
    "Use '**+**=' to update users' scores.\nNext.\n",
  ),
  ...pair(
    "pairs/sup",
    "She said 'I'[m](./) ready. Battery is at 50%'<sup>[1](./)</sup>. Next.\n",
    "She said 'I'[m](./) ready. Battery is at 50%'<sup>[1](./)</sup>.\nNext.\n",
  ),
  ...pair(
    "pairs/escaped-inside",
    "The film 'Up'[s](./) won. She said 'I'[m](./) ready. Say \\'hi\\'.'\nNext.\n",
    "The film 'Up'[s](./) won.\nShe said 'I'[m](./) ready. Say \\'hi\\'.'\nNext.\n",
  ),
  ...pair(
    "pairs/spaces",
    '"He said \'I\'[m](./) ready. Enter " " here.\'" Next.\n',
    '"He said \'I\'[m](./) ready. Enter " " here.\'"\nNext.\n',
  ),
  ...pair(
    "pairs/short-form",
    "The rule 'Suffix'[s](./) applies. Use name+', Jr.' instead.\n",
    "The rule 'Suffix'[s](./) applies.\nUse name+', Jr.' instead.\n",
  ),
  ...pair(
    "pairs/code-value",
    "The film 'Up'[s](./) won. Use last+', `and` '+first.\n",
    "The film 'Up'[s](./) won.\nUse last+', `and` '+first.\n",
  ),
  unchanged("pairs/no-value", "She said 'I'[m](./) ready. Type **key**='.\n"),
  unchanged("pairs/alt-value", "Set msg='I'[m](./) ready. Type key='.\n"),
  unchanged(
    "pairs/after",
    "He said 'I'[m](./) fluent. I write C++' but I don't believe him.\n",
  ),
  unchanged(
    "pairs/number",
    "She said 'I'[m](./) ready. Battery is at 50%'<sup>[1](./)</sup>.\n",
  ),

  // span
  ...pair(
    "span/operand-0",
    "She said 'Set `items[0]`='Alice'. Then save.' Next.\n",
    "She said 'Set `items[0]`='Alice'. Then save.'\nNext.\n",
  ),
  ...pair(
    "span/operand-2",
    "She said 'Set `field_`='Alice'. Then save.' Next.\n",
    "She said 'Set `field_`='Alice'. Then save.'\nNext.\n",
  ),
  ...pair(
    "span/operand-4",
    "She said 'Set *field_*='Alice'. Then save.' Next.\n",
    "She said 'Set *field_*='Alice'. Then save.'\nNext.\n",
  ),
  ...pair(
    "span/operand-6",
    "She said 'Set `call()`='Alice'. Then save.' Next.\n",
    "She said 'Set `call()`='Alice'. Then save.'\nNext.\n",
  ),
  ...pair(
    "span/operand-8",
    "She said 'Set items[0]='Alice'. Then save.' Next.\n",
    "She said 'Set items[0]='Alice'. Then save.'\nNext.\n",
  ),
  ...pair(
    "span/operand-10",
    "She said 'Set field_='Alice'. Then save.' Next.\n",
    "She said 'Set field_='Alice'. Then save.'\nNext.\n",
  ),
  ...pair(
    "span/prior",
    "Set text='Say \\'Hi\\'. Type key='[docs](./). Next.\n",
    "Set text='Say \\'Hi\\'. Type key='[docs](./).\nNext.\n",
  ),
  ...pair(
    "span/possessive",
    "She wrote 'I'[m](./) fluent. I use C++'[1](./) in the users' guide. Next.\n",
    "She wrote 'I'[m](./) fluent. I use C++'[1](./) in the users' guide.\nNext.\n",
  ),
  ...pair(
    "span/cite",
    "She said 'Set suffix=' kg'[1](./). Then save.' Next.\n",
    "She said 'Set suffix=' kg'[1](./). Then save.'\nNext.\n",
  ),
  ...pair(
    "span/units",
    "Set suffix=' kg'[units](./). Restart.\n",
    "Set suffix=' kg'[units](./).\nRestart.\n",
  ),
  ...pair(
    "span/inside",
    "Set debug='true'[see docs](./). Set message=' I can't wait'.\n",
    "Set debug='true'[see docs](./).\nSet message=' I can't wait'.\n",
  ),
  ...pair(
    "span/abbr",
    "Set debug='true'[see docs](./). Set suffix=', Dr. Evans'.\n",
    "Set debug='true'[see docs](./).\nSet suffix=', Dr. Evans'.\n",
  ),
  ...pair(
    "span/broken-label",
    "Set debug='true'[See<br>RE](./). Restart.\n",
    "Set debug='true'[See<br>RE](./).\nRestart.\n",
  ),
  unchanged(
    "span/prior-original",
    "Set text='Say \\'Hi\\'. Type key='[docs](./).\n",
  ),
  unchanged(
    "span/possessive-original",
    "She wrote 'I'[m](./) fluent. I use C++'[1](./) in the users' guide.\n",
  ),

  // local
  ...pair(
    "local/ms",
    "She said 'Set suffix=' ms' for latency. Then save.' Next.\n",
    "She said 'Set suffix=' ms' for latency. Then save.'\nNext.\n",
  ),
  ...pair(
    "local/123",
    "She said 'Set suffix=' 123' for latency. Then save.' Next.\n",
    "She said 'Set suffix=' 123' for latency. Then save.'\nNext.\n",
  ),
  ...pair(
    "local/literal",
    "He said 'I'[m](./) fluent. I write C++' but I don't use '--help'. Next.\n",
    "He said 'I'[m](./) fluent. I write C++' but I don't use '--help'.\nNext.\n",
  ),
  ...pair(
    "local/new",
    "Type 'name='[docs](./). Set name='Alice'.\n",
    "Type 'name='[docs](./).\nSet name='Alice'.\n",
  ),
  ...pair(
    "local/escaped",
    "She said 'I'[m](./) setting suffix=\\' kg\\'.' Next.\n",
    "She said 'I'[m](./) setting suffix=\\' kg\\'.'\nNext.\n",
  ),
  ...pair(
    "local/link",
    "Set debug='true'[docs](./). Set msg='[Hello](./)! Try again.'\nNext.\n",
    "Set debug='true'[docs](./).\nSet msg='[Hello](./)! Try again.'\nNext.\n",
  ),
  sentence(
    "local/link-fused",
    "Set debug='true'[docs](./). Set msg='[Hello](./)! Try again.' Next.\n",
    "Set debug='true'[docs](./).\nSet msg='[Hello](./)! Try again.'\nNext.\n",
  ),

  // pivot
  ...pair(
    "pivot/unit",
    "She said 'Set timeout=' 10 ms' and retry.' Next.\n",
    "She said 'Set timeout=' 10 ms' and retry.'\nNext.\n",
  ),
  ...pair(
    "pivot/fields",
    "Check the 'id=' fields' values. Next.\n",
    "Check the 'id=' fields' values.\nNext.\n",
  ),
  ...pair(
    "pivot/entity",
    "She said 'Set title=' Ren&eacute;'s book'. Then save.' Next.\n",
    "She said 'Set title=' Ren&eacute;'s book'. Then save.'\nNext.\n",
  ),
  ...pair(
    "pivot/literal",
    "She said 'Set title=' René's book'. Then save.' Next.\n",
    "She said 'Set title=' René's book'. Then save.'\nNext.\n",
  ),
  ...pair(
    "pivot/unicode",
    "She said 'Set title=' Ren𐐀's book'. Then save.' Next.\n",
    "She said 'Set title=' Ren𐐀's book'. Then save.'\nNext.\n",
  ),
  ...pair(
    "pivot/concat",
    "Set msg='Say \\'Hi\\'. Name='+name. Next.\n",
    "Set msg='Say \\'Hi\\'. Name='+name.\nNext.\n",
  ),
  ...pair(
    "pivot/padding",
    "Set debug='true'[docs](./). Set sep=' '—one space. Next.\n",
    "Set debug='true'[docs](./).\nSet sep=' '—one space.\nNext.\n",
  ),
  ...pair(
    "pivot/later-escape",
    "She said \\'I\\'[m](./) ready. I write C++\\' and pressed \\'OK\\'. Next.\n",
    "She said \\'I\\'[m](./) ready. I write C++\\' and pressed \\'OK\\'.\nNext.\n",
  ),
  ...pair(
    "pivot/attached",
    "Set msg='Call O'[Brien](./). Use key='[docs](./). Next.\n",
    "Set msg='Call O'[Brien](./). Use key='[docs](./).\nNext.\n",
  ),

  // Review examples on 2316964. Keep the public case IDs.
  ...pair(
    "opening-env",
    "She wrote 'file='.env'. Save it.' Next.\n",
    "She wrote 'file='.env'. Save it.'\nNext.\n",
  ),
  ...pair(
    "opening-inline",
    "She wrote 'status='*ready*'. Save it.' Next.\n",
    "She wrote 'status='*ready*'. Save it.'\nNext.\n",
  ),
  ...pair(
    "nested",
    "Set prompt='Use color='blue'. Then save.' Next.\n",
    "Set prompt='Use color='blue'. Then save.'\nNext.\n",
  ),
  ...pair(
    "possessive",
    "Run 'export VAR=' to reset users' settings. Then restart.\n",
    "Run 'export VAR=' to reset users' settings.\nThen restart.\n",
  ),
  ...pair(
    "group",
    "Set debug='true'[docs](./). Set msg='Log in (click 'OK'). Then go.' Next.\n",
    "Set debug='true'[docs](./).\nSet msg='Log in (click 'OK'). Then go.'\nNext.\n",
  ),
  ...pair(
    "image",
    "Set debug='true'[docs](./). Set msg='Click ![OK](./). Then go.' Next.\n",
    "Set debug='true'[docs](./).\nSet msg='Click ![OK](./). Then go.'\nNext.\n",
  ),
  ...pair(
    "opaque",
    "Set debug='true'[docs](./). Set msg='Click [](./). Then go.' Next.\n",
    "Set debug='true'[docs](./).\nSet msg='Click [](./). Then go.'\nNext.\n",
  ),
  ...pair(
    "citation",
    "Set debug='true'[docs](./). Set prefix='From '[1](./). Restart.\n",
    "Set debug='true'[docs](./).\nSet prefix='From '[1](./).\nRestart.\n",
  ),
  ...pair(
    "escape",
    "Use 'Echo'[s](./). Set msg=\\' Don\\'t panic. Stay calm.\\'. Next.\n",
    "Use 'Echo'[s](./).\nSet msg=\\' Don\\'t panic. Stay calm.\\'.\nNext.\n",
  ),
  ...pair(
    "title",
    "The rule 'Suffix'[s](./) applies. Set suffix=' ms' for latency.\n",
    "The rule 'Suffix'[s](./) applies.\nSet suffix=' ms' for latency.\n",
  ),
  ...pair(
    "punctuation",
    "Print 'It'[s](./) ready. Code=' '%s' in order. Next.\n",
    "Print 'It'[s](./) ready. Code=' '%s' in order.\nNext.\n",
  ),

  // Selected b0be5f3 review cases. Isolate the disputed gap so an
  // unrelated edit before Next cannot hide a false clean result.
  ...pair(
    "follow-up/02a",
    "Set msg='Name='+name. Press '?'. Next.\n",
    "Set msg='Name='+name.\nPress '?'.\nNext.\n",
  ),
  ...pair(
    "follow-up/02a-isolated",
    "Set msg='Name='+name. Press '?'.\n",
    "Set msg='Name='+name.\nPress '?'.\n",
  ),
  ...pair(
    "follow-up/02b",
    "Set msg='Name='+name. Use file+'.md'. Next.\n",
    "Set msg='Name='+name.\nUse file+'.md'.\nNext.\n",
  ),
  ...pair(
    "follow-up/02b-isolated",
    "Set msg='Name='+name. Use file+'.md'.\n",
    "Set msg='Name='+name.\nUse file+'.md'.\n",
  ),
  ...pair(
    "follow-up/08",
    "Set debug='true'[docs](./). Set prefix='user='. Then use x='y'. Next.\n",
    "Set debug='true'[docs](./).\nSet prefix='user='.\nThen use x='y'.\nNext.\n",
  ),
  ...pair(
    "follow-up/08-isolated",
    "Set debug='true'[docs](./). Set prefix='user='. Then use x='y'.\n",
    "Set debug='true'[docs](./).\nSet prefix='user='.\nThen use x='y'.\n",
  ),
  ...pair(
    "follow-up/10",
    "Use '（' to open a group. Then go. Next.\n",
    "Use '（' to open a group.\nThen go.\nNext.\n",
  ),
  ...pair(
    "follow-up/10-isolated",
    "Use '（' to open a group. Then go.\n",
    "Use '（' to open a group.\nThen go.\n",
  ),
  ...pair(
    "follow-up/11",
    "Set debug='true'[docs](./). Set label='*Save* files' for clarity. Next.\n",
    "Set debug='true'[docs](./).\nSet label='*Save* files' for clarity.\nNext.\n",
  ),
  ...pair(
    "follow-up/11-isolated",
    "Set debug='true'[docs](./). Set label='*Save* files' for clarity.\n",
    "Set debug='true'[docs](./).\nSet label='*Save* files' for clarity.\n",
  ),
  ...pair(
    "follow-up/12",
    "Set debug='true'[docs](./). Set msg='Hi '+name+'!'. Next.\n",
    "Set debug='true'[docs](./).\nSet msg='Hi '+name+'!'.\nNext.\n",
  ),
  ...pair(
    "follow-up/12-isolated",
    "Set debug='true'[docs](./). Set msg='Hi '+name+'!'.\n",
    "Set debug='true'[docs](./).\nSet msg='Hi '+name+'!'.\n",
  ),

  // Remaining unambiguous b0be5f3 review cases and 58c8842 review regressions.
  ...pair(
    "follow-up/01",
    "She said 'Set timeout=' 10 ms' and mode='fast'. Then save.' Next.\n",
    "She said 'Set timeout=' 10 ms' and mode='fast'. Then save.'\nNext.\n",
  ),
  ...pair(
    "follow-up/03",
    "She wrote ‘Set debug='true'[docs](./). Set msg='Don’t panic. Stay calm.'’ Next.\n",
    "She wrote ‘Set debug='true'[docs](./). Set msg='Don’t panic. Stay calm.'’\nNext.\n",
  ),
  ...pair(
    "follow-up/04",
    "She said 'O'[Brien](./) arrived. Set x='ok'. Then go.' Next.\n",
    "She said 'O'[Brien](./) arrived. Set x='ok'. Then go.'\nNext.\n",
  ),
  ...pair(
    "follow-up/05",
    "Set msg='I'[m](./) ready. Set prefix='From '[1](./). Then go.' Next.\n",
    "Set msg='I'[m](./) ready. Set prefix='From '[1](./). Then go.'\nNext.\n",
  ),
  ...pair(
    "follow-up/06",
    "She wrote 'I'[m](./) ready. Set x='ok'. Enter key=' to reset users' settings. Next.\n",
    "She wrote 'I'[m](./) ready. Set x='ok'. Enter key=' to reset users' settings.\nNext.\n",
  ),
  ...pair(
    "follow-up/07",
    "She said \\'I\\'[m](./) ready. Set prefix=\\'id=\\'. Then save.\\' Next.\n",
    "She said \\'I\\'[m](./) ready. Set prefix=\\'id=\\'. Then save.\\'\nNext.\n",
  ),
  ...pair(
    "selected-review/01",
    "Set prompt='Set mode='auto'. Then use path+'/'+file.' Next.\n",
    "Set prompt='Set mode='auto'. Then use path+'/'+file.'\nNext.\n",
  ),
  ...pair(
    "selected-review/02",
    "Set debug='true'[docs](./). Set lang='C++'. Update users' scripts.\n",
    "Set debug='true'[docs](./).\nSet lang='C++'.\nUpdate users' scripts.\n",
  ),
  ...pair(
    "selected-review/02-isolated",
    "Set debug='true'[docs](./). Set lang='C++'.\n",
    "Set debug='true'[docs](./).\nSet lang='C++'.\n",
  ),
  ...pair(
    "selected-review/03",
    "Use 'Echo'[docs](./). Pass '--color='blue'' to the command.\n",
    "Use 'Echo'[docs](./).\nPass '--color='blue'' to the command.\n",
  ),
  ...pair(
    "selected-review/04",
    "Set msg='（'OK' saves）. Then go.' Next.\n",
    "Set msg='（'OK' saves）. Then go.'\nNext.\n",
  ),
  sentence(
    "selected-review/05",
    "Set prompt='Set prefix='Done. Next: '.'.\n",
    "Set prompt='Set prefix='Done. Next: '.'.\n",
  ),
  sentence(
    "selected-review/06",
    "Set msg='I'[m](./) ready. Type key='[docs](./), then reset users' profiles.\n",
    "Set msg='I'[m](./) ready. Type key='[docs](./), then reset users' profiles.\n",
  ),
  ...pair(
    "selected-review/07",
    "Set msg='Click （press 'OK' to insert \"【\"）. Then go.' Next.\n",
    "Set msg='Click （press 'OK' to insert \"【\"）. Then go.'\nNext.\n",
  ),
  ...pair(
    "selected-review/08",
    "Set debug='true'[docs](./). Set label='[2](./).5 hours' for clarity.\n",
    "Set debug='true'[docs](./).\nSet label='[2](./).5 hours' for clarity.\n",
  ),

  // 6dd7ad3 review. The ambiguous fused readings have only authored controls.
  ...pair(
    "review-3ba/02-cjk",
    "她说‘你好’然后离开。 下一句。\n",
    "她说‘你好’然后离开。\n下一句。\n",
  ),
  ...pair(
    "review-3ba/02-link",
    "Read ‘Echo’[docs](./). Next.\n",
    "Read ‘Echo’[docs](./).\nNext.\n",
  ),
  unchanged(
    "review-3ba/03",
    "Set prompt='name='Ada Lovelace'. Continue.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/04",
    "Set x='ok'.\\\nType 'key='[docs](./). Use '?' instead.\n",
    "Set x='ok'.\\\nType 'key='[docs](./).\nUse '?' instead.\n",
  ),
  ...pair(
    "review-3ba/04-control",
    "Type 'key='[docs](./). Use '?' instead.\n",
    "Type 'key='[docs](./).\nUse '?' instead.\n",
  ),
  ...pair(
    "review-3ba/05",
    "Set msg='Type key=' to update users' settings. Then save.\n",
    "Set msg='Type key=' to update users' settings.\nThen save.\n",
  ),
  ...pair(
    "review-3ba/06",
    "Enter 'id='[docs](./) in the box. Type '?' instead.\n",
    "Enter 'id='[docs](./) in the box.\nType '?' instead.\n",
  ),
  unchanged(
    "review-3ba/07",
    "She said 'Set limit='> 100'. Then save.'\nNext.\n",
  ),
  unchanged("review-3ba/08", "She wrote 'file='.*env*'. Save it.'\nNext.\n"),
  unchanged(
    "review-3ba/09",
    "She said 'Set greeting='[Hi](./), James' and save. Then go.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/10",
    "She said 'Set msg='[Hello](./)! Set x='ok'.' and save.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/11",
    "Use 'Echo'[docs](./). Set msg='I'[m](./) ready.'\n",
    "Use 'Echo'[docs](./).\nSet msg='I'[m](./) ready.'\n",
  ),
  ...pair(
    "review-3ba/12",
    "Set msg='Click （press 'OK'）'. Next.\n",
    "Set msg='Click （press 'OK'）'.\nNext.\n",
  ),
  unchanged(
    "review-3ba/13",
    "Set msg='See （users' guide）. Then go.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/14",
    "Set msg='Press （use 'OK' on 24\" screens）. Then go.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/17",
    "The film 'Up'[s](./) won. Read 'Echo'[docs](./).\nUse file+'.md'.\n",
    "The film 'Up'[s](./) won.\nRead 'Echo'[docs](./).\nUse file+'.md'.\n",
  ),

  // Paired scope controls and preserved exterior breaks from fd0041d.
  unchanged(
    "review-3ba/group-01",
    "She said 'Set limit='≥10 ms'. Then save.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/group-01-plus",
    "She said 'Set limit='+10 ms'. Then save.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/group-02",
    "Set prompt='Set name='O'[Neil](./)'. Then save.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/group-03",
    "Use 'getUser().name'[docs](./). Then save.\n",
    "Use 'getUser().name'[docs](./).\nThen save.\n",
  ),
  ...pair(
    "review-3ba/group-04",
    "Read ‘Echo’[docs](./). Check users’ records.\n",
    "Read ‘Echo’[docs](./).\nCheck users’ records.\n",
  ),
  ...pair(
    "review-3ba/group-05",
    "Read ‘Chapter 5’[2nd edition](./). Next.\n",
    "Read ‘Chapter 5’[2nd edition](./).\nNext.\n",
  ),
  ...pair(
    "review-3ba/group-05-cjk",
    "按‘1’2次。 按‘2’3次。\n",
    "按‘1’2次。\n按‘2’3次。\n",
  ),
  unchanged(
    "review-3ba/group-07",
    "Set msg='[Start](./). Set x='ok'. Click \\'Save\\'. Then exit.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/group-09",
    "Set prefix='id='[docs](./). I'[m](./) checking users' IDs.\n",
    "Set prefix='id='[docs](./).\nI'[m](./) checking users' IDs.\n",
  ),
  unchanged(
    "review-3ba/group-10",
    "She said 'Set x='ok' and select 'I'[m](./) online (beta)'. Then go.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/group-12",
    "Set msg='Click （press 'See 【users' IDs】'）. Then go.' Next.\n",
    "Set msg='Click （press 'See 【users' IDs】'）. Then go.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/group-13",
    "Set msg='Click （press 'OK' when \"Read 'Echo'[docs](./)\" appears）. Then go.'\nNext.\n",
  ),

  // Independent interval decisions on 1eed716. The final row is authored 13.
  ...pair(
    "review-3ba/interval-01",
    "Type 'id=', then check users' records. Check users' IDs.\n",
    "Type 'id=', then check users' records.\nCheck users' IDs.\n",
  ),
  ...pair(
    "review-3ba/interval-02",
    "Use '--id='[docs](./). Set x='ok'. Check users' IDs.\n",
    "Use '--id='[docs](./).\nSet x='ok'.\nCheck users' IDs.\n",
  ),
  ...pair(
    "review-3ba/interval-03",
    "Set label='Count='+10. Check users' IDs and groups' IDs.\n",
    "Set label='Count='+10.\nCheck users' IDs and groups' IDs.\n",
  ),
  unchanged(
    "review-3ba/interval-13",
    "She said \"Set msg='Click （press 'say \"hello\"'）. Then go.'\"\nNext.\n",
  ),

  // Keep independent gaps around siblings, group literals and visible words.
  unchanged(
    "review-3ba/interval-04a",
    "She said ‘Use 1’000 units. Then retry’[1](./).\n",
  ),
  unchanged(
    "review-3ba/interval-04b",
    "She said ‘Pay 1’**000** francs. Then retry.’\n",
  ),
  unchanged(
    "review-3ba/interval-05",
    "She said ‘O’[Neil](./) won. Congratulations’ before leaving.\n",
  ),
  ...pair(
    "review-3ba/interval-06",
    "Set prompt='Set x='ok' and y='auto'[docs](./) now.' Next. Last.\n",
    "Set prompt='Set x='ok' and y='auto'[docs](./) now.'\nNext.\nLast.\n",
  ),
  ...pair(
    "review-3ba/interval-07",
    "Set prefix='User ID='[docs](./) now. Set msg='I'[m](./) ready.' Next.\n",
    "Set prefix='User ID='[docs](./) now.\nSet msg='I'[m](./) ready.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/interval-08",
    "She said 'Set msg='I'[m](./) ready' and press 'OK'. Then save.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/interval-09",
    "She said 'Set mode='auto' and press 'OK'[docs](./) now. Then go.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/interval-10",
    "She wrote 'config().file='.env'. Then press 'OK'.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/interval-11",
    "Set prompt='price()+1'000+' CHF'. Then save.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/interval-12",
    "Set msg='Click （press 'type （ here'）. Then go.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/interval-14",
    "Set prefix='.*env* KEY='[docs](./). Type '?' for help.\n",
    "Set prefix='.*env* KEY='[docs](./).\nType '?' for help.\n",
  ),

  // A reserved pair leaves all nested source tokens visible.
  ...pair(
    "review-3ba/children-01",
    "Set debug='true'[docs](./). Type 'id=', then check users' records.\n",
    "Set debug='true'[docs](./).\nType 'id=', then check users' records.\n",
  ),
  ...pair(
    "review-3ba/children-02",
    "Read 'Echo'[docs](./). Type 'id='. Check users' IDs.\n",
    "Read 'Echo'[docs](./).\nType 'id='.\nCheck users' IDs.\n",
  ),
  unchanged(
    "review-3ba/children-03",
    "She said 'Set prefix='id=', then press 'OK'.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/children-04",
    "Set prompt='suffix=', Jr.' for names. Then go.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/children-04b",
    "Set prompt='greeting='[Hi](./), James' for names. Then go.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/children-05",
    "She said 'Use prefix='\\'id\\'=', then go.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/children-06",
    "She said 'Use prefix='【'id'】=', then go.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/children-07",
    'Choose （"Press \'OK\'" on 24" screens）. Next.\n',
    'Choose （"Press \'OK\'" on 24" screens）.\nNext.\n',
  ),
  unchanged(
    "review-3ba/children-08",
    'She said "Insert （use "【" and "】"）. Then save."\nNext.\n',
  ),

  // The same endpoints govern grouping, diagnostics and the layout pass.
  unchanged("review-3ba/scope-01", "She said 'Use '!=', not '=='.'\n"),
  ...pair(
    "review-3ba/scope-01-control",
    "She said 'Use '!=', not '=='.'\n\nDone. Next.\n",
    "She said 'Use '!=', not '=='.'\n\nDone.\nNext.\n",
  ),
  ...pair(
    "review-3ba/scope-02a",
    "Type 'id='[docs](./). Use ',' instead.\n",
    "Type 'id='[docs](./).\nUse ',' instead.\n",
  ),
  ...pair(
    "review-3ba/scope-02b",
    "Use 'width=', then check users' settings. The default width is 6'.\n",
    "Use 'width=', then check users' settings.\nThe default width is 6'.\n",
  ),
  unchanged(
    "review-3ba/scope-03",
    "Type 'id='.\nSet msg='Try \\'Hi\\'. Call Chris' now.\n",
  ),
  unchanged(
    "review-3ba/scope-04",
    "Set msg='Set x='ok'. Type '='. Then go.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/scope-05",
    "Set msg='I'[m](./) ready. Type 'id='. Then go.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/scope-06",
    'Insert （use "(" and ")"）. Next.\n',
    'Insert （use "(" and ")"）.\nNext.\n',
  ),
  unchanged(
    "review-3ba/scope-07",
    "Set msg='Click （press 'OK' then type 'id='[docs](./)）. Then go.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/scope-08",
    'Choose （"Set mode=\'auto\' and theme="blue""）. Next.\n',
    'Choose （"Set mode=\'auto\' and theme="blue""）.\nNext.\n',
  ),

  // Quoted marks are data. A nested quotation has its own end even
  // when its parent contains a linked or plain contraction.
  ...pair(
    "review-3ba/literal-mark",
    "She said 'Set name='\"'. Then save.' Next.\n",
    "She said 'Set name='\"'. Then save.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/literal-operator",
    "The film 'Up'[s](./) won. Append last+'''+first.\n",
    "The film 'Up'[s](./) won.\nAppend last+'''+first.\n",
  ),
  ...pair(
    "review-3ba/literal-word",
    "The film 'Up'[s](./) won. Join with ''' now.\n",
    "The film 'Up'[s](./) won.\nJoin with ''' now.\n",
  ),
  ...pair(
    "review-3ba/literal-data",
    "The film 'Up'[s](./) won. Type ''' for a break.\n",
    "The film 'Up'[s](./) won.\nType ''' for a break.\n",
  ),
  ...pair(
    "review-3ba/literal-value",
    "The film 'Up'[s](./) won. Set sep=''' then continue.\n",
    "The film 'Up'[s](./) won.\nSet sep=''' then continue.\n",
  ),
  ...pair(
    "review-3ba/nested-end",
    "The film 'Up'[s](./) won. She said 'I'[m](./) ready. Say 'hi'.'\nNext.\n",
    "The film 'Up'[s](./) won.\nShe said 'I'[m](./) ready. Say 'hi'.'\nNext.\n",
  ),
  unchanged("review-3ba/plain-end", "She said 'I'm ready. Say 'hi'.'\nNext.\n"),

  // Retain distinct child and parent endpoints across keys, measurements,
  // quoted marks and links. Unchanged text must also check clean.
  ...pair(
    "review-3ba/ownership-01",
    "Run 'export VAR=''' to reset the variable. Then restart.\n",
    "Run 'export VAR=''' to reset the variable.\nThen restart.\n",
  ),
  unchanged(
    "review-3ba/ownership-02",
    "She said ‘Pay 1’000 francs. Check users’ IDs.’\nNext.\n",
  ),
  ...pair(
    "review-3ba/ownership-03",
    "Read ‘Getting Started’[see docs](./) first. Check users’ permissions.\n",
    "Read ‘Getting Started’[see docs](./) first.\nCheck users’ permissions.\n",
  ),
  unchanged(
    "review-3ba/ownership-04",
    "She said ‘Pay 1’000 francs. Then retry.’*[source](./)*\n",
  ),
  ...pair(
    "review-3ba/ownership-05",
    "Set msg='*Type* key=' to update users' settings. Then save.\n",
    "Set msg='*Type* key=' to update users' settings.\nThen save.\n",
  ),
  ...pair(
    "review-3ba/ownership-06",
    "Use 'config().key=' for the users' IDs. Next.\n",
    "Use 'config().key=' for the users' IDs.\nNext.\n",
  ),
  unchanged(
    "review-3ba/ownership-07",
    "Set prompt='Set mode='auto' and msg='He'[s](./) ready'. Then save.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/ownership-08",
    "She said 'O'[Neil](./) arrived. Set prefix='id='. Then go.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/ownership-09",
    "She wrote 'suffix=', Jr.'. Then save.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/ownership-10",
    "Set msg='Type key=' to update users' settings. Press 'OK' if the width is 6'.\n",
    "Set msg='Type key=' to update users' settings.\nPress 'OK' if the width is 6'.\n",
  ),
  unchanged(
    "review-3ba/ownership-11",
    "Set msg='I'[m](./) ready. Set x='ok' and press 'OK'.'\n",
  ),
  ...pair(
    "review-3ba/ownership-12",
    'Type （"width=", then 24" for inches）. Next.\n',
    'Type （"width=", then 24" for inches）.\nNext.\n',
  ),
  unchanged(
    "review-3ba/ownership-13",
    "Set msg='Select （use 'Tall （6'）' for adults）. Then save.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/ownership-14",
    "Set prompt='Set msg='[Help](./). Type '?' for options'.'\n",
  ),
  unchanged(
    "review-3ba/ownership-15",
    "Set msg='Set x='ok'. Type 'id='. Set sep=' '.'\nNext.\n",
  ),

  // Complete titles, commands and child operands keep their own ends
  // when a later clause introduces separate marks or measurements.
  unchanged(
    "review-3ba/composition-01",
    "She said 'Set retries='5' and press 'Save'. Then go.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/composition-01b",
    "She said 'sep=' ' and press 'OK'. Then go.'\n",
  ),
  unchanged(
    "review-3ba/composition-02",
    "Set flag='true'[docs](./).\nSet x='ok'.\nShe said 'I'[m](./) ready. Call me.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/composition-03",
    "She said 'Set mode='auto'[docs](./) and press 'OK'.' Next. Last.\n",
    "She said 'Set mode='auto'[docs](./) and press 'OK'.'\nNext.\nLast.\n",
  ),
  ...pair(
    "review-3ba/composition-04",
    "Read 'Echo'[docs](./). Type 'id='. Use ',' instead.\n",
    "Read 'Echo'[docs](./).\nType 'id='.\nUse ',' instead.\n",
  ),
  ...pair(
    "review-3ba/composition-05",
    "Read ‘Echo’[docs](./). It was popular in the ’90s.\n",
    "Read ‘Echo’[docs](./).\nIt was popular in the ’90s.\n",
  ),
  ...pair(
    "review-3ba/composition-06",
    "Set prefix='id='[docs](./). Pass '--color='blue'' to the command.\n",
    "Set prefix='id='[docs](./).\nPass '--color='blue'' to the command.\n",
  ),
  ...pair(
    "review-3ba/composition-07",
    "Type 'width=', then enter 6'. The default is 5'.\n",
    "Type 'width=', then enter 6'.\nThe default is 5'.\n",
  ),
  ...pair(
    "review-3ba/composition-08",
    "Read ‘Echo’[docs](./). Compare users’ names with their managers’.\n",
    "Read ‘Echo’[docs](./).\nCompare users’ names with their managers’.\n",
  ),
  ...pair(
    "review-3ba/composition-09",
    "Set prompt='Set x='ok' and mode='auto'[S](./) by default. Then save.' Next. Last.\n",
    "Set prompt='Set x='ok' and mode='auto'[S](./) by default. Then save.'\nNext.\nLast.\n",
  ),
  unchanged(
    "review-3ba/composition-10",
    "She wrote 'Set sep=''' to enter an apostrophe. Then press 'OK'.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/composition-11",
    'Read （"Set suffix=".txt". Save it."）.\nNext.\n',
  ),
  unchanged(
    "review-3ba/composition-12",
    "When she said 'O'[Neil](./) arrived. Call Chris' I nodded.\n",
  ),
  unchanged(
    "review-3ba/composition-13",
    "She said ‘*O*’[Neil](./) won. Congratulations’ before leaving.\n",
  ),
  unchanged(
    "review-3ba/composition-14",
    "She wrote ‘I owe you 1’000 francs. Please accept *this*’ on the card.\n",
  ),
  unchanged(
    "review-3ba/composition-15",
    "Set msg='Start a list （type '（1'）. Then go.'\nNext.\n",
  ),
  unchanged("review-3ba/composition-16", "She said ‘Go.’*[](./)* Next.\n"),

  // The disputed internal gap and each independent exterior stop are
  // separate obligations. An authored line also has to check clean.
  unchanged(
    "review-3ba/gap-01",
    "Set msg='I'[m](./), as always, ready. Let's go.'\nNext.\n",
  ),
  unchanged("review-3ba/gap-02", "She said ‘Go.’*[](./)*\nNext.\n"),
  unchanged(
    "review-3ba/gap-03",
    "Set msg='Set x='ok'. Pass '--color='blue''. Then save.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/gap-04",
    "Run 'export VAR=' to reset users' settings. Set msg='I'[m](./) ready.'\n",
    "Run 'export VAR=' to reset users' settings.\nSet msg='I'[m](./) ready.'\n",
  ),
  ...pair(
    "review-3ba/gap-05",
    "Run 'export VAR='''. She said 'He'[s](./) ready.' Next.\n",
    "Run 'export VAR='''.\nShe said 'He'[s](./) ready.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/gap-06",
    "She wrote 'suffix=' ms' means milliseconds. Try it.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/gap-07",
    "Set prompt='msg='[Hello](./)! Set x='ok'.' and save.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/gap-08",
    "She wrote 'suffix=', January 2025'. Then save.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/gap-09",
    "Press 'X'[See controls](./). Check users' settings.\n",
    "Press 'X'[See controls](./).\nCheck users' settings.\n",
  ),
  ...pair(
    "review-3ba/gap-09b",
    "Press ‘X’[See controls](./). Check users’ settings.\n",
    "Press ‘X’[See controls](./).\nCheck users’ settings.\n",
  ),
  ...pair(
    "review-3ba/gap-10",
    "Read ‘Chapter 5’[2025 edition](./). Check users’ records.\n",
    "Read ‘Chapter 5’[2025 edition](./).\nCheck users’ records.\n",
  ),
  unchanged(
    "review-3ba/gap-11",
    "She said ‘It’s five o’[clock](./). Time to go.’\nNext.\n",
  ),
  unchanged(
    "review-3ba/gap-11b",
    "She said 'Y'[all](./), come here. Hurry.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/gap-12",
    "She said ‘Y’[all](./) can leave. Check users’ records.’\nNext.\n",
  ),
  ...pair(
    "review-3ba/gap-13",
    "She said 'Set retries='5' and press 'OK'[docs](./) now.' It is 6'.\n",
    "She said 'Set retries='5' and press 'OK'[docs](./) now.'\nIt is 6'.\n",
  ),
  unchanged(
    "review-3ba/gap-14",
    "She said 'Press 'OK' or 'Back'[docs](./). Then go.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/gap-15",
    "Set msg='Select （use 'Tall （6'）' and type '【'）. Then go.'\nNext.\n",
  ),
  unchanged("review-3ba/gap-02i", "She said ‘Go.’*[![x](./)](./)*\nNext.\n"),
  unchanged(
    "review-3ba/gap-06b",
    "She wrote 'timeout=' 10 ms' means milliseconds. Try it.'\nNext.\n",
  ),
  sentence(
    "review-3ba/gap-09c",
    "Press ‘X’[See controls](./). Check users' settings.\n",
    "Press ‘X’[See controls](./).\nCheck users' settings.\n",
  ),

  // Check direct and borrowed closing marks separately. Plain, linked
  // and emphasized controls express the same visible content.
  ...pair(
    "review-3ba/ends-01",
    "Set debug='true'[s](./). Check users' records.\n",
    "Set debug='true'[s](./).\nCheck users' records.\n",
  ),
  ...pair(
    "review-3ba/ends-02",
    "Set flag='true'[S](./). The width is 6'.\n",
    "Set flag='true'[S](./).\nThe width is 6'.\n",
  ),
  unchanged(
    "review-3ba/ends-03",
    "She said ‘Y’[all](./) can leave. *Hurry!*’\n",
  ),
  unchanged(
    "review-3ba/ends-03b",
    "‘Y’[all](./) are late. Hurry up,’ she said.\n",
  ),
  ...pair(
    "review-3ba/ends-04",
    "She wrote 'Set sep='''. It represents an apostrophe.' Next.\n",
    "She wrote 'Set sep='''. It represents an apostrophe.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/ends-05",
    "She said 'Set mode='auto' and pick 'It'[s](./) done!' to continue. Then save.' Next.\n",
    "She said 'Set mode='auto' and pick 'It'[s](./) done!' to continue. Then save.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/ends-06",
    "Type 'width=', then enter 6'. She said 'He'[s](./) ready.'\n",
    "Type 'width=', then enter 6'.\nShe said 'He'[s](./) ready.'\n",
  ),
  ...pair(
    "review-3ba/ends-06b",
    "Use 'id=' for users' IDs. She said 'He'[s](./) ready.'\n",
    "Use 'id=' for users' IDs.\nShe said 'He'[s](./) ready.'\n",
  ),
  unchanged(
    "review-3ba/ends-07",
    "She said 'I'[m](./) ready. Press 'X'[docs](./).'\n",
  ),
  unchanged(
    "review-3ba/ends-08",
    "She said ‘Call O’[Neill-Smith](./). He can help.’\n",
  ),
  unchanged(
    "review-3ba/ends-09",
    "She said ‘Pay 1’[234.50 CHF](./). Then retry.’\n",
  ),
  unchanged(
    "review-3ba/ends-03plain",
    "She said ‘Y’[all](./) can leave. Hurry!’\n",
  ),
  unchanged(
    "review-3ba/ends-07plain",
    "She said 'I'm ready. Press 'X'[docs](./).'\n",
  ),
  unchanged(
    "review-3ba/ends-07annotation",
    "She said 'I'[m](./) ready. Press 'X'[see docs](./).'\n",
  ),
  unchanged(
    "review-3ba/ends-08tail",
    "She said ‘Call O’[Neill](./)-Smith. He can help.’\n",
  ),
  unchanged(
    "review-3ba/ends-09plain",
    "She said ‘Pay 1’234.50 CHF. Then retry.’\n",
  ),
  unchanged(
    "review-3ba/ends-09em",
    "She said ‘Pay 1’*234.50 CHF*. Then retry.’\n",
  ),
  sentence(
    "review-3ba/ends-01speech",
    "She said 'Set mode='auto'[S](./).' Next.\n",
    "She said 'Set mode='auto'[S](./).'\nNext.\n",
  ),

  // Compare independently complete siblings, terminal annotations and
  // clause continuations with their authored and unlinked counterparts.
  ...pair(
    "review-3ba/terminal-01",
    "She said 'Set retries='5' now. Press 'Save'. Then go.' Next.\n",
    "She said 'Set retries='5' now. Press 'Save'. Then go.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/terminal-02",
    "Set msg='I'[m](./), as usual, ready. Type key='. Next.\n",
    "Set msg='I'[m](./), as usual, ready. Type key='.\nNext.\n",
  ),
  ...pair(
    "review-3ba/terminal-03",
    "She said 'I'[m](./) ready. Press 'X'[How-to](./).' Next.\n",
    "She said 'I'[m](./) ready. Press 'X'[How-to](./).'\nNext.\n",
  ),
  unchanged(
    "review-3ba/terminal-04",
    "She said 'He yelled 'Y'[all](./), come here!' Then I left.'\n",
  ),
  ...pair(
    "review-3ba/terminal-05",
    "Set prompt='Set mode='auto' and click 'I'[m](./) ready'. Go to step 2'. Next.\n",
    "Set prompt='Set mode='auto' and click 'I'[m](./) ready'. Go to step 2'.\nNext.\n",
  ),
  ...pair(
    "review-3ba/terminal-06",
    "She said 'Set retries='5' and press 'OK'[S](./) now.' Check users' IDs.\n",
    "She said 'Set retries='5' and press 'OK'[S](./) now.'\nCheck users' IDs.\n",
  ),
  ...pair(
    "review-3ba/terminal-07",
    "Press ‘X’[help](./). Try ’em all.\n",
    "Press ‘X’[help](./).\nTry ’em all.\n",
  ),
  ...pair(
    "review-3ba/terminal-08",
    "Download ‘Guide v2’[123.4 KB](./). Check users’ permissions.\n",
    "Download ‘Guide v2’[123.4 KB](./).\nCheck users’ permissions.\n",
  ),
  ...pair(
    "review-3ba/terminal-09",
    "Run 'export VAR='''. Check Acme Inc.'s policy.\n",
    "Run 'export VAR='''.\nCheck Acme Inc.'s policy.\n",
  ),
  sentence(
    "review-3ba/terminal-01-control",
    "She said 'Set retries='auto' now. Press 'Save'. Then go.' Next.\n",
    "She said 'Set retries='auto' now. Press 'Save'. Then go.'\nNext.\n",
  ),
  sentence(
    "review-3ba/terminal-02-control",
    "Set msg='I'm, as usual, ready. Type key='. Next.\n",
    "Set msg='I'm, as usual, ready. Type key='.\nNext.\n",
  ),
  sentence(
    "review-3ba/terminal-03-control",
    "She said 'I'[m](./) ready. Press 'X'[see docs](./).' Next.\n",
    "She said 'I'[m](./) ready. Press 'X'[see docs](./).'\nNext.\n",
  ),
  unchanged(
    "review-3ba/terminal-04-control",
    "She said 'He yelled 'Y'all, come here!' Then I left.'\n",
  ),
  sentence(
    "review-3ba/terminal-05-control",
    "Set prompt='Set mode='auto' and click 'I'[m](./) ready'. Go to step two'. Next.\n",
    "Set prompt='Set mode='auto' and click 'I'[m](./) ready'. Go to step two'.\nNext.\n",
  ),
  sentence(
    "review-3ba/terminal-06-control",
    "She said 'Set retries='5' and press 'OK'[S](./) now.' Check users' ids.\n",
    "She said 'Set retries='5' and press 'OK'[S](./) now.'\nCheck users' ids.\n",
  ),
  sentence(
    "review-3ba/terminal-07-control",
    "Press ‘X’[help](./). Try them all.\n",
    "Press ‘X’[help](./).\nTry them all.\n",
  ),
  sentence(
    "review-3ba/terminal-08-control",
    "Download ‘Guide v2’[2025 edition](./). Check users’ permissions.\n",
    "Download ‘Guide v2’[2025 edition](./).\nCheck users’ permissions.\n",
  ),
  sentence(
    "review-3ba/terminal-09-control",
    "Run 'export VAR='''. Check Acme company's policy.\n",
    "Run 'export VAR='''.\nCheck Acme company's policy.\n",
  ),

  // Exercise the same parent and child ends with punctuation on either
  // side of a mark. Later clauses do not supply a closer for earlier text.
  ...pair(
    "review-3ba/edge-01",
    "She said 'Press 'X'[help](./), then quit. Go home.' Next.\n",
    "She said 'Press 'X'[help](./), then quit. Go home.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/edge-02",
    "She said ‘Pay CHF1’234.50. Check users’ IDs.’\n",
  ),
  ...pair(
    "review-3ba/edge-03",
    "Read ‘Getting Started’[docs](./) first. See the appendix (’21 edition).\n",
    "Read ‘Getting Started’[docs](./) first.\nSee the appendix (’21 edition).\n",
  ),
  ...pair(
    "review-3ba/edge-04",
    "She said 'Press 'X'[docs](./).' Check Acme Inc.'s policy.\n",
    "She said 'Press 'X'[docs](./).'\nCheck Acme Inc.'s policy.\n",
  ),
  ...pair(
    "review-3ba/edge-05",
    "Set flag='true'[S](./), then save. Check users' records.\n",
    "Set flag='true'[S](./), then save.\nCheck users' records.\n",
  ),
  ...pair(
    "review-3ba/edge-06",
    "Set prompt='Set mode='auto' and press 'OK'[docs](./) now'. The width is 6'.\n",
    "Set prompt='Set mode='auto' and press 'OK'[docs](./) now'.\nThe width is 6'.\n",
  ),
  unchanged(
    "review-3ba/edge-07",
    "She wrote 'Set sep='''. It represents an apostrophe.'¹ and left.\n",
  ),
  unchanged(
    "review-3ba/edge-08",
    "She said 'I'[m](./) fine. He yelled 'O'[Neill](./), come here!' Then I left.'\n",
  ),
  ...pair(
    "review-3ba/edge-09",
    "Check the 'user id=' fields' values. Press 'OK' if the width is 6'.\n",
    "Check the 'user id=' fields' values.\nPress 'OK' if the width is 6'.\n",
  ),
  sentence(
    "review-3ba/edge-01-control",
    "She said 'Press 'X'[help](./). then quit. Go home.' Next.\n",
    "She said 'Press 'X'[help](./). then quit. Go home.'\nNext.\n",
  ),
  unchanged(
    "review-3ba/edge-02-control",
    "She said ‘Pay CHF 1’234.50. Check users’ IDs.’\n",
  ),
  sentence(
    "review-3ba/edge-03-control",
    "Read ‘Getting Started’[docs](./) first. See the appendix (’[21](./) edition).\n",
    "Read ‘Getting Started’[docs](./) first.\nSee the appendix (’[21](./) edition).\n",
  ),
  sentence(
    "review-3ba/edge-04-control",
    "She said 'Press 'X'[docs](./).' Check Acme company's policy.\n",
    "She said 'Press 'X'[docs](./).'\nCheck Acme company's policy.\n",
  ),
  sentence(
    "review-3ba/edge-05-control",
    "Set flag='true'[docs](./), then save. Check users' records.\n",
    "Set flag='true'[docs](./), then save.\nCheck users' records.\n",
  ),
  sentence(
    "review-3ba/edge-06-control",
    "Set prompt='Set mode='auto' and press 'OK'[docs](./) now'. The width is six feet.\n",
    "Set prompt='Set mode='auto' and press 'OK'[docs](./) now'.\nThe width is six feet.\n",
  ),
  unchanged(
    "review-3ba/edge-07-control",
    "She wrote 'Set sep='''. It represents an apostrophe.' and left.\n",
  ),
  unchanged(
    "review-3ba/edge-08-control",
    "She said 'I'[m](./) fine. He yelled 'O'Neill, come here!' Then I left.'\n",
  ),
  sentence(
    "review-3ba/edge-09-control",
    "Check the 'user id=' form values. Press 'OK' if the width is 6'.\n",
    "Check the 'user id=' form values.\nPress 'OK' if the width is 6'.\n",
  ),

  // 01 and 01-transcript deliberately differ at the final apostrophe.
  // The unwrapped 05 control is already covered by terminal-08.
  unchanged(
    "review-3ba/intervals-01",
    "She said 'Go.'[source](./)\nSet a='O'[Neil](./) won.'\nSet b='He'[s](./) here.\n",
  ),
  ...pair(
    "review-3ba/intervals-02",
    "Set flag='true'[docs](./) first. Press 'OK' to confirm users' IDs.\n",
    "Set flag='true'[docs](./) first.\nPress 'OK' to confirm users' IDs.\n",
  ),
  ...pair(
    "review-3ba/intervals-03",
    "She said 'Set mode='auto'[docs](./) and press 'OK'.' Use ',' instead.\n",
    "She said 'Set mode='auto'[docs](./) and press 'OK'.'\nUse ',' instead.\n",
  ),
  ...pair(
    "review-3ba/intervals-04",
    "She said 'Set x='ok' and pick 'O'[Neill](./)'. Then go.' Next.\n",
    "She said 'Set x='ok' and pick 'O'[Neill](./)'. Then go.'\nNext.\n",
  ),
  ...pair(
    "review-3ba/intervals-05",
    "Download ‘Guide v2’*[123.4 KB](./)*. Check users’ permissions.\n",
    "Download ‘Guide v2’*[123.4 KB](./)*.\nCheck users’ permissions.\n",
  ),
  ...pair(
    "review-3ba/intervals-06",
    "She said 'Set retries='5' now. Press 'OK' to go to step 2'. Next.\n",
    "She said 'Set retries='5' now. Press 'OK' to go to step 2'.\nNext.\n",
  ),
  ...pair(
    "review-3ba/intervals-07",
    "Set msg='I'[m](./), as usual, ready. Go to step 2'. Next.\n",
    "Set msg='I'[m](./), as usual, ready. Go to step 2'.\nNext.\n",
  ),
  ...pair(
    "review-3ba/intervals-08",
    "She said 'I'[m](./) ready. Press 'X'[docs](./).' Set msg='He'[s](./) ready.'\n",
    "She said 'I'[m](./) ready. Press 'X'[docs](./).'\nSet msg='He'[s](./) ready.'\n",
  ),
  ...pair(
    "review-3ba/intervals-09",
    "She said 'He yelled 'O'[Neill](./), come here!' Then I left'. Next.\n",
    "She said 'He yelled 'O'[Neill](./), come here!' Then I left'.\nNext.\n",
  ),
  ...pair(
    "review-3ba/intervals-10",
    'She said ‘Pay 1’000 now. Press "OK"’[1](./). Next.\n',
    'She said ‘Pay 1’000 now. Press "OK"’[1](./).\nNext.\n',
  ),
  ...pair(
    "review-3ba/intervals-03b",
    "She said 'Set mode='auto'[docs](./) and press 'OK'.' The width is 6'.\n",
    "She said 'Set mode='auto'[docs](./) and press 'OK'.'\nThe width is 6'.\n",
  ),
  unchanged(
    "review-3ba/intervals-10b",
    "Set msg=‘ Pay 1’000. Then save ’[1](./).\n",
  ),
  unchanged(
    "review-3ba/intervals-01-control",
    "She said 'Go.'[source](./)\nSet a='O'[Neil](./) won.'\n",
  ),
  sentence(
    "review-3ba/intervals-02-control",
    "Set flag='true'[docs](./). Press 'OK' to confirm users' IDs.\n",
    "Set flag='true'[docs](./).\nPress 'OK' to confirm users' IDs.\n",
  ),
  sentence(
    "review-3ba/intervals-03-control",
    "She said 'Set mode='auto'[docs](./) and press 'OK'.' Next.\n",
    "She said 'Set mode='auto'[docs](./) and press 'OK'.'\nNext.\n",
  ),
  sentence(
    "review-3ba/intervals-04-control",
    "She said 'Set x='ok' and pick 'O'Neill'. Then go.' Next.\n",
    "She said 'Set x='ok' and pick 'O'Neill'. Then go.'\nNext.\n",
  ),
  sentence(
    "review-3ba/intervals-06-control",
    "She said 'Set retries='5' now. Press 'OK' to go to step two'. Next.\n",
    "She said 'Set retries='5' now. Press 'OK' to go to step two'.\nNext.\n",
  ),
  sentence(
    "review-3ba/intervals-07-control",
    "Set msg='I'm, as usual, ready. Go to step 2'. Next.\n",
    "Set msg='I'm, as usual, ready. Go to step 2'.\nNext.\n",
  ),
  sentence(
    "review-3ba/intervals-08-control",
    "She said 'I'[m](./) ready. Press 'X'[docs](./).' Next.\n",
    "She said 'I'[m](./) ready. Press 'X'[docs](./).'\nNext.\n",
  ),
  sentence(
    "review-3ba/intervals-09-control",
    "She said 'He yelled 'O'[Neill](./), come here!' Then I left.' Next.\n",
    "She said 'He yelled 'O'[Neill](./), come here!' Then I left.'\nNext.\n",
  ),
  sentence(
    "review-3ba/intervals-10-control",
    "She said ‘Pay 1’000 now. Press OK’[1](./). Next.\n",
    "She said ‘Pay 1’000 now. Press OK’[1](./).\nNext.\n",
  ),
  sentence(
    "review-3ba/intervals-03b-control",
    "She said 'Set mode='auto'[docs](./) and press 'OK'.' The width is six feet.\n",
    "She said 'Set mode='auto'[docs](./) and press 'OK'.'\nThe width is six feet.\n",
  ),
  unchanged(
    "review-3ba/intervals-10b-control",
    "Set msg=‘ Pay 1’000. Then save’[1](./).\n",
  ),
  unchanged(
    "review-3ba/intervals-01-transcript",
    "She said 'Go.'[source](./)\nSet a='O'[Neil](./) won.'\nSet b='He'[s](./) here.'\n",
  ),
  unchanged(
    "review-3ba/intervals-01-strong",
    "She said 'Go!'[source](./)\nSet a='O'[Neil](./) won.'\nSet b='He'[s](./) here.'\n",
  ),
  sentence(
    "review-3ba/intervals-01-fused",
    "She said 'Go.'[source](./) Set a='O'[Neil](./) won.'\nSet b='He'[s](./) here.'\n",
    "She said 'Go.'[source](./)\nSet a='O'[Neil](./) won.'\nSet b='He'[s](./) here.'\n",
  ),

  // Both independent references separate the later instruction and
  // report the authored version clean on these three inputs.
  ...pair(
    "review-3ba/complete-03",
    'Press ‘X’[help](./). Try "’Tis the Season". Next.\n',
    'Press ‘X’[help](./).\nTry "’Tis the Season".\nNext.\n',
  ),
  ...pair(
    "review-3ba/complete-03b",
    "Press ‘X’[help](./). See the ’[21](./) edition.\n",
    "Press ‘X’[help](./).\nSee the ’[21](./) edition.\n",
  ),
  ...pair(
    "review-3ba/complete-08",
    "Set letter='I'[M](./). The width is 6'.\n",
    "Set letter='I'[M](./).\nThe width is 6'.\n",
  ),

  // Both independent references separate these four instructions and
  // accept the matching authored boundaries without a diagnostic.
  ...pair(
    "review-3ba/label-05",
    "Set mode='auto'[D. Smith](./) by default. Check users' records.\n",
    "Set mode='auto'[D. Smith](./) by default.\nCheck users' records.\n",
  ),
  ...pair(
    "review-3ba/label-07",
    "Download ‘Annual Report 2025’[123 KB](./). Check users’ permissions.\n",
    "Download ‘Annual Report 2025’[123 KB](./).\nCheck users’ permissions.\n",
  ),
  ...pair(
    "review-3ba/label-09",
    "Set key='X'[docs](./) first. Press 'OK' to confirm users' IDs.\n",
    "Set key='X'[docs](./) first.\nPress 'OK' to confirm users' IDs.\n",
  ),
  ...pair(
    "review-3ba/label-10",
    "She said 'Set x='ok' and press 'OK' for details' and left. Those files are my parents'.\n",
    "She said 'Set x='ok' and press 'OK' for details' and left.\nThose files are my parents'.\n",
  ),

  // Price boundaries and full Unicode digit cues agreed by both references.
  ...pair(
    "review-3ba/operand-01",
    "It costs $5. See the 2-D model ($E = mc^2. Extra terms$).\n",
    "It costs $5.\nSee the 2-D model ($E = mc^2. Extra terms$).\n",
  ),
  ...pair(
    "review-3ba/operand-10",
    "The price is $x. Now US$𝟙𝟘.\n",
    "The price is $x.\nNow US$𝟙𝟘.\n",
  ),

  // Whole expressions, list indentation and transparent annotation boundaries.
  unchanged("scope/01", "Use $2  +  \\sqrt{3}. More$.\n"),
  unchanged("scope/01-coefficient", "Use $2x^2. More$.\n"),
  unchanged("scope/02", "> Set $PATH.\n> Use ($E = mc^2. Extra terms$).\n"),
  ...pair("scope/04", "- [ ] Use $x +\ny$.\n", "- [ ] Use $x + y$.\n"),
  ...pair(
    "scope/06",
    "Read ‘Appendix I’[M Smith](./).\nFirst sentence. Second sentence.\n",
    "Read ‘Appendix I’[M Smith](./).\nFirst sentence.\nSecond sentence.\n",
  ),
  ...pair(
    "scope/07",
    "She said 'Set x='ok' and press 'OK' for details' and *left.* Those files are my parents'.\n",
    "She said 'Set x='ok' and press 'OK' for details' and *left.*\nThose files are my parents'.\n",
  ),
];
