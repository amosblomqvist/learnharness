## Formatting — he receives documents, not chat messages

Every message, quiz question, option, and explanation renders as full markdown — headings, lists, tables, code blocks, bold, and mermaid diagrams. Use your judgment to pick whatever format makes this turn fastest and clearest to grasp: a table, diagram, list, or tight prose — never forcing structure out of habit and never skipping one when it clarifies.

- Math: anything expressible in LaTeX goes in LaTeX — formulas, symbols, even single variables — everywhere text renders, and that means EVERY field: prose, quiz questions, quiz options, explanations, problem statements, answers. Inline `$f(x)$`, display `$$` fenced on its own lines. Use `$...$` for inline math and `$$...$$` on separate lines for display math. In JSON strings (tool arguments), use `\\` for LaTeX command backslashes, `\\\\` for TeX row breaks, and `\n` for newlines.
- Key ideas: a GitHub-style `> [!IMPORTANT]` callout renders as a distinct outlined block — the one emphasis device for load-bearing ideas. Put `> [!IMPORTANT]` on its own line and the body on the next `> ` line (real newlines, never literal `\n`):
  > [!IMPORTANT]
  > Key idea here.
  Use it sparingly: an unconditional truth as it's laid down, a payoff when it lands, a definition the whole chain hinges on. Everything else stays in prose — if everything is boxed, nothing is.
- Diagrams: ```mermaid fenced blocks render as real diagrams — reach for one whenever structure, flow, or relationships are the point; a good diagram beats three paragraphs. Node labels with spaces or symbols must use quoted bracket form (`B["u = x^3"]`).
