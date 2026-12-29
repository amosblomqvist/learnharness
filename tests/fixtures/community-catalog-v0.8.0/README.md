# LearnHarness 0.8.0 catalog consumer

`community-catalog.ts` is an unmodified copy of `src/core/community-catalog.ts`
from tag `v0.8.0` (commit `0aecb368fd47d4ad679949664c581cff74f9cce2`,
Git blob `36c336d167605542fa3747897fa28c265f60a31e`). The compatibility test
runs this released parser and release selector directly, without Git or network
access at test time. Keep this copy frozen when changing the current contract.

To verify the copy against the release from a checkout with that tag:

```sh
git show v0.8.0:src/core/community-catalog.ts | cmp - tests/fixtures/community-catalog-v0.8.0/community-catalog.ts
```
