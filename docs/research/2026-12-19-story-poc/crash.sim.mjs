// A pretend disk: writes sit in a cache until flush; a crash drops the cache. Worst case for every step.
const disk = (files) => { let safe = { ...files }, seen = { ...files }; return { trunc: (n) => ((seen[n] = ""), (safe[n] = "")), create: (n) => (seen[n] = safe[n] = ""), write: (n, v) => (seen[n] = v), flush: (n) => (safe[n] = seen[n]), rename: (a, b) => { seen[b] = seen[a]; safe[b] = safe[a]; delete seen[a]; delete safe[a]; }, after: (lazy) => (lazy ? safe : seen)["note.txt"] }; };
const naive = [(d) => {}, (d) => d.trunc("note.txt"), (d) => d.write("note.txt", "at 8")];
const careful = [(d) => d.create("tmp"), (d) => d.write("tmp", "at 8"), (d) => d.flush("tmp"), (d) => d.rename("tmp", "note.txt")];
for (const [n, save] of Object.entries({ naive, careful, "careful without flush": careful.filter((_, i) => i !== 2) }))
  console.log(n, save.map((_, k) => { const d = disk({ "note.txt": "at 6" }); save.slice(0, k + 1).forEach((f) => f(d)); return `after ${k + 1}: ${JSON.stringify(d.after(false))} / cache lost ${JSON.stringify(d.after(true))}`; }).join(" | "));
// A thousand crashes, each after a random step, with the cache lost or kept at random.
for (const [n, save] of Object.entries({ naive, careful })) {
  const start = performance.now(); let lost = 0;
  for (let i = 0; i < 1000; i++) { const d = disk({ "note.txt": "at 6" }); save.slice(0, 1 + Math.floor(Math.random() * save.length)).forEach((f) => f(d)); if (!["at 6", "at 8"].includes(d.after(Math.random() < 0.5))) lost++; }
  console.log(`${n}: 1000 crashes, ${lost} lost notes, ${(performance.now() - start).toFixed(1)} ms`);
}
