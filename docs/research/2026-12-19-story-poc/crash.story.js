// The narration. {name} marks the next word, so a picture can move when that word is spoken. One picture for the whole film.
export const title = "Why people are excited about Blood";
export const about = "Why people are excited about Blood, the language from the team behind OpenCode, told as an experiment. One note, one disk and one save: the save is crashed after every step, first by accident, then on purpose with a pretend disk.";
export const voice = "michael";
export const spoken = {};
export const scenes = [
	{ say: "More than 2,500 people have {star}starred a language they can't even {run}run yet. It's called {name}Blood, and it comes from the team behind OpenCode. To see why they're excited, let's lose a {lose}note.", hold: 0.6 },
	{ say: "This {note}note is on your disk. Call Mum, at six. You change it to {eight}eight, and press {save}save. One, {a1}open the file. Two, {a2}clear it. Three... and the {cut}power goes out. So what's in the {file}file now?", hold: 1.9 },
	{ say: "{none}Nothing. The old text was already gone, and the new text never arrived. You lost the note by {lost}saving it.", hold: 0.6 },
	{ say: "You would never catch this in a test. The power has to go out in exactly that {gap}gap. So you'd want to pull the plug after {each}every single step, over and over. Nobody does that to a real computer.", hold: 0.4 },
	{ say: "Now here is the same {look}save in Blood. It doesn't say which disk. It only says, I {needs}need files. So a test can {un}unplug the real disk, and {in}plug in a pretend one, that lives in memory.", hold: 0.7 },
	{ say: "A pretend disk crashes whenever you tell it to. After step {cr1}one, the note still says six. After step {cr2}two, it's empty. After step {cr3}three, empty again, because the new text hadn't reached the disk yet. Two ways to lose it, and no broken {done}computer.", hold: 0.8 },
	{ say: "Here's the {fix}fix. Leave the old note alone. Put the new one in a {tmp}second file, and {fl}flush it, so it's really on the disk. Only then, {sw}swap them, in one step.", hold: 0.9 },
	{ say: "Four steps now. I'll crash it after {again}each one. Pick the step that loses the {pick}note.", hold: 6.4 },
	{ say: "{nope}None of them. You get the old note, or the new one. Never an {never}empty one.", hold: 0.9 },
	{ say: "Now make that a {thou}thousand crashes. With a pretend disk, that's seconds, not days. And that's what {why}excites people. An AI writes code faster than anyone can check it. So the checking has to get {fast}fast too.", hold: 0.6 },
	{ say: "It goes further. When the AI changes {one}one function, Blood checks only that one, and whatever {uses}uses it. The team says that takes {ms}32 milliseconds.", hold: 0.7 },
	{ say: "And that one {line}line does a second job. It says files. It doesn't say network. So if an AI slips a {net}network call into this function, it doesn't {no}compile.", hold: 0.8 },
	{ say: "You'd expect to pay for all that in {cost}speed. But in our own test, their first tool searched 58,000 files in {bg}201 milliseconds. Ripgrep, the usual {rg}choice, took 280.", hold: 0.8 },
	{ say: "So is it real, or {out}hype? Nobody outside can tell yet. The language isn't out, and you just watched a model of the idea, not Blood running. But you can {today}use the trick today, in any language. Hand your function its {disk}disk, instead of letting it find one. Then pull the {plug}plug yourself.", hold: 1.2 },
];
