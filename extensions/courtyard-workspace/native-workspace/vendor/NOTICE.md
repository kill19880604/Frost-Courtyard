# Original chat Markdown dependencies

These unmodified browser distributions and original license documents were copied
from the locally available SillyTavern 1.19.0 package-lock and node_modules. No
package was fetched or executed to generate these copies.

- Showdown 2.1.0, MIT; `SillyTavern/node_modules/showdown/dist/showdown.min.js`,
  SHA256 `88eb6fbbe0c270ddf3384aee0c9620d070e090a26e07c67421ae36c903b5d649`.
  npm lock integrity: `sha512-/6NVYu4U819R2pUIk79n67SYgJHWCce0a5xTP979WbNp0FL9MN1I1QK662IDU1b6JzKTvmhgI7T7JYIxBi3kMQ==`.
  Original license: `showdown.LICENSE`.
- DOMPurify 3.4.2, MPL-2.0 OR Apache-2.0; `SillyTavern/node_modules/dompurify/dist/purify.es.mjs`,
  SHA256 `5038b1ba3f63c1094b5e77141cbe064a9158a7cca0a95bc856ddddd8db116928`.
  npm lock integrity: `sha512-lHeS9SA/IKeIFFyYciHBr2n0v1VMPlSj843HdLOwjb2OxNwdq9Xykxqhk+FE42MzAdHvInbAolSE4mhahPpjXA==`.
  Original dual license: `dompurify.LICENSE`.

The original converter option list from SillyTavern `public/script.js` and the
standalone underscore output extension from `public/scripts/showdown-underscore.js`
are adapted in `../frost-markdown.js` under the original AGPL-3.0 license; they
no longer reference ST globals. Native presentation restricts automatically
loaded media to authenticated native attachment records. It does not execute
arbitrary message HTML or transfer account/role data to a model.