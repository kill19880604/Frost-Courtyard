# Frozen worldbook import conversion

AGPL-3.0-only. Copyright SillyTavern contributors. License copied verbatim from the project's frozen ST edition. The source is the existing project ST 1.19 (public base commit 06bde939fb1e9c4c8d8641d810f0a916b5bce127). The three function bodies below are reproduced as-is from `SillyTavern/public/scripts/world-info.js` after LF normalization, only adding module export and narrowing constant definitions to their original used values. `worldbookTemplate()` is the project's existing frozen ST new-entry template adapter. No DOM or live ST service is required. The extracted function bodies were compared with the official clean recovery of the same pinned upstream commit: all three were byte-identical after LF normalization.

- convertAgnaiMemoryBook: line 5506, LF-normalized function SHA256 `87efaac49075bcb370ce03ecf7181af01e09983c235237311b57bbb30d128101`
- convertRisuLorebook: line 5551, LF-normalized function SHA256 `7303f711da9290c6b7f51a3bee2148d0721dfe581fbf954426e8b9656d073a82`
- convertNovelLorebook: line 5596, LF-normalized function SHA256 `22daff77d9a0f22aa79c24a13362407abcf26ff2e45b0b32c6afc4cc122d6642`

Frost validates user-selected input byte size/format and performs physical CAS before saving via its own native repository. Known Risu numeric `useProbability` is stored as equivalent boolean truthiness, matching the original scanner boolean condition. Existing independent plain ST JSON imports keep the original bytes.
