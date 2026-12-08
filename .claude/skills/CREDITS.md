# Credits

The skills in this directory are adapted from [mattpocock/skills](https://github.com/mattpocock/skills) at commit `9169c92c5e53` (2026-12-08), which is published under the MIT License reproduced below.

| Skill here | Adapted from | Changes |
| --- | --- | --- |
| `set-scope` | `skills/productivity/grilling` and `grill-me` | Rounds are asked through the question dialog in batches of up to four; the settled decisions are written to `.scratch/<effort>/scope.md`. |
| `to-spec` | `skills/engineering/to-spec` | Reads the scope file; publishes to the local markdown tracker only. |
| `to-tickets` | `skills/engineering/to-tickets` | Publishes to the local markdown tracker only; issue-tracker branches removed. |
| `implement-spec` | `skills/engineering/implement-spec` | No pull-request flow; tickets close by status line; implementers stop and report on undecided design questions; uses this repo's checks and Claude Code's built-in code review. |
| `tdd` | `skills/engineering/tdd` | Seams come from the spec; names this repo's test, typecheck and lint commands. `tests.md` and `mocking.md` are unchanged copies. |

The adaptations are part of this repository and carry its license. The original text remains under:

```
MIT License

Copyright (c) 2026 Matt Pocock

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
