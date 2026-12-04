// Markup that question Markdown cannot produce (pseudo-elements, inline SVG,
// grid, multi-column, transforms, masks, vertical text, form controls), and a
// wrapped first-baseline inline-block inside another, as the session page
// glues inline math to its punctuation (`.lh-nobreak`), added to a mounted
// reference to compare the snapshot serializer with html-to-image.
export const edgeCaseCss = `
.eq-before::before { content: "→ "; color: rgb(220, 80, 80); font-weight: 700; }
.eq-after::after { content: " ✓" attr(data-x); color: rgb(80, 200, 120); }
.eq-counter { counter-reset: eq; } .eq-counter > li { counter-increment: eq; list-style: none; } .eq-counter > li::before { content: counter(eq, lower-greek) ". "; }
.eq-quote q { quotes: "«" "»"; }
.eq-grid { display: grid; grid-template-columns: 1fr 2fr; gap: 6px 12px; } .eq-grid > :first-child { order: 2; grid-column: 2; }
.eq-flex { display: flex; gap: 8px; flex-direction: row-reverse; } .eq-flex > * { flex: 1 1 0; order: -1; }
.eq-cols { column-count: 2; column-rule: 2px dashed rgb(120, 120, 200); column-gap: 20px; }
.eq-box { border: 3px double rgb(200, 150, 0); border-radius: 12px 4px; outline: 2px dotted rgb(0, 200, 200); outline-offset: 3px; box-shadow: 3px 3px 6px rgba(0,0,0,.5); padding: 6px; }
.eq-grad { background: linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255)) no-repeat 10px 5px / 80% 60%, rgb(40, 40, 40); height: 30px; }
.eq-transform { transform: rotate(-4deg) translateX(10px); transform-origin: 0 0; display: inline-block; }
.eq-ellipsis { display: block; width: 120px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.eq-clamp { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; width: 160px; }
.eq-vertical { writing-mode: vertical-rl; height: 80px; border: 1px solid; text-orientation: upright; }
.eq-deco { text-decoration: underline wavy rgb(255, 0, 200) 2px; text-underline-offset: 4px; text-emphasis: filled circle rgb(0, 255, 0); }
.eq-abs { position: relative; height: 40px; } .eq-abs > span { position: absolute; right: 4px; bottom: 2px; clip-path: circle(40%); opacity: .7; filter: blur(.5px); }
.eq-shape { float: left; width: 40px; height: 40px; shape-outside: circle(50%); shape-margin: 4px; border-radius: 50%; background: rgb(90, 90, 160); }
.eq-mask { -webkit-mask-image: linear-gradient(black, transparent); mask-image: linear-gradient(black, transparent); }
.eq-blend { mix-blend-mode: difference; isolation: isolate; }
.eq-upper { text-transform: uppercase; letter-spacing: 2px; word-spacing: 6px; font-variant: small-caps; }
.eq-glue, .eq-glue > span { display: inline-block; vertical-align: baseline; baseline-source: first; } .eq-glue > span { width: 4em; }
.eq-table td, .eq-table th { border: 1px solid rgb(100, 100, 100); padding: 2px 6px; vertical-align: top; } .eq-table { border-collapse: separate; border-spacing: 3px; caption-side: bottom; }
`;
export const edgeCaseHtml = `
<h1>Heading one</h1><h3 class="eq-before">Heading three</h3>
<p class="eq-after" data-x="!">Para with <a href="#fixture">a link</a>, <sup>sup</sup>/<sub>sub</sub>, <kbd>Ctrl</kbd>, <mark>mark</mark>, <abbr title="t">abbr</abbr>, <code>code</code>, <em>em</em>, <strong>strong</strong>, <s>struck</s>, <u>under</u>.</p>
<ul><li>one<ul><li>nested<ul><li>deep</li></ul></li></ul></li><li><input type="checkbox" checked> task done</li><li><input type="checkbox"> task open</li></ul>
<ol start="3" type="i"><li>roman</li><li>two<ol><li>nested ol</li></ol></li></ol>
<ol class="eq-counter"><li>greek counter</li><li>second</li></ol>
<blockquote><p>Quoted <q>inner</q> text.</p></blockquote><div class="eq-quote"><q>custom quotes</q></div><hr>
<table class="eq-table"><caption>Caption</caption><thead><tr><th colspan="2">Wide header</th></tr></thead><tbody><tr><td rowspan="2">tall</td><td>a</td></tr><tr><td>b</td></tr></tbody></table>
<details open><summary>Summary</summary><p>Details body</p></details>
<p dir="rtl">مرحبا بالعالم <bdi>abc</bdi> שלום</p><p lang="hi">संस्कृतम् भाषा 😀 ✓ “smart” — dash…</p>
<pre style="overflow-x:auto"><code>const veryLongLine = "${"x".repeat(160)}";</code></pre>
<p><img alt="pixel" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwyBAJmBEcYAAIeiCfeEJmZWAAAAAElFTkSuQmCC" width="24" height="24" style="image-rendering:pixelated"> image</p>
<p>Inline svg <svg width="40" height="20" viewBox="0 0 40 20" style="fill:currentColor;color:rgb(255,120,0)"><rect x="2" y="2" width="16" height="16"/><circle cx="30" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="2"/><text x="20" y="18" font-size="8">T</text></svg> end.</p>
<div class="eq-grid"><div>grid a</div><div>grid b</div><div>grid c</div></div>
<div class="eq-flex"><span>flex 1</span><span>flex 2</span></div>
<div class="eq-cols">Multi column text that is long enough to flow into the second column of this block, with a dashed rule between them and more words.</div>
<div class="eq-box">Box with double border, radius, outline and shadow.</div><div class="eq-grad"></div>
<p><span class="eq-transform">rotated</span> <span class="eq-ellipsis">ellipsis text that is far too long to fit</span></p>
<div class="eq-clamp">Clamped text that goes on for a while so that it needs more than two lines in this narrow box here.</div>
<div style="display:flex;gap:10px"><div class="eq-vertical">縦書き text</div><p class="eq-deco">Decorated text</p></div>
<div class="eq-abs">abs container<span>abs child</span></div>
<p><span class="eq-shape"></span>Text flowing around a floated circle with a shape outside, long enough to wrap around it a few times here.</p>
<p>Glued <span class="eq-glue"><span>first line second line</span>.</span> text sits on the first line.</p>
<p class="eq-mask">Masked paragraph fading out.</p><p class="eq-blend" style="background:rgb(200,200,0)">Blend</p><p class="eq-upper">Upper ßtraße</p>
<p style="display:none">hidden para</p><p hidden>hidden attribute</p><p style="visibility:hidden">invisible</p>
<textarea rows="2">textarea value</textarea> <select><option>one</option><option selected>two</option></select> <input value="input value"> <button>Button</button>
`;
