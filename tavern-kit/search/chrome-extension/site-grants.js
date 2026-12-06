export const referenceSites = [
  { id: 'pixiv', label: 'Pixiv', origins: ['https://www.pixiv.net/*'] },
  { id: 'artstation', label: 'ArtStation', origins: ['https://www.artstation.com/*'] },
  { id: 'danbooru', label: 'Danbooru 和图片', origins: ['https://danbooru.donmai.us/*', 'https://cdn.donmai.us/*'] },
];

export async function referenceAccess() {
  return Object.fromEntries(await Promise.all(referenceSites.map(async ({ id, origins }) =>
    [id, await chrome.permissions.contains({ origins })])));
}
