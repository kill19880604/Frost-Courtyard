# Pinned SillyTavern compatibility source and license

This development/recovery input is the delta against SillyTavern at the exact
public upstream revision and tree recorded in `build-inputs.lock.json`, not
an unrelated new copy of the upstream program. The upstream project and its
contributors retain their copyright. Source:
https://github.com/SillyTavern/SillyTavern (license: GNU Affero General Public
License, version 3; the exact license bytes are pinned in the same lock).

Frost Courtyard's modified compatibility portion is supplied as corresponding
source in `sillytavern.patch` together with the specified base revision, lock,
and build scripts. Those portions incorporating upstream AGPL source remain
under the upstream license terms. The repository does not rely on an external
live SillyTavern server at runtime in its standalone native topology. The
limited source snapshots of lore/vision routines retain their own provenance
and full license files under `tavern-kit/adapters/frozen-lore-1_19/` and
`tavern-kit/adapters/frozen-vision-1_19/`.

The normal native build does not download or include the full SillyTavern
program. These compatibility and test inputs remain available for restoration,
comparative tests and migration of existing records. User data, private
credentials, restricted third-party assets, downloaded model weights and
unapproved executable components are not part of a public source or QA
artifact.
