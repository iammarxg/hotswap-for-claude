// Saves a text file from the worker and waits until it is really on disk.
const settled = (id, limit = 15000) => new Promise(resolve => {
  const finish = ok => { chrome.downloads.onChanged.removeListener(changed); clearTimeout(timer); resolve(ok); };
  const changed = delta => {
    if (delta.id !== id) return;
    if (delta.state?.current === 'complete') finish(true);
    else if (delta.state?.current === 'interrupted') finish(false);
  };
  chrome.downloads.onChanged.addListener(changed);
  const timer = setTimeout(finish, limit, false);
  chrome.downloads.search({ id }).then(([item]) => { if (item?.state === 'complete') finish(true); else if (item?.state === 'interrupted') finish(false); }, () => {});
});

export async function saveText(text, filename, type = 'application/json') {
  // Firefox refuses data addresses but its background page can make Blob ones.
  // Chrome's worker is the other way round.
  const blobUrl = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` })) : null;
  try {
    const id = await chrome.downloads.download({ url: blobUrl || `data:${type};charset=utf-8,${encodeURIComponent(text)}`, filename, saveAs: false });
    if (!await settled(id)) throw new Error('The file was not saved completely. Try again.');
    return id;
  } finally { if (blobUrl) URL.revokeObjectURL(blobUrl); }
}
