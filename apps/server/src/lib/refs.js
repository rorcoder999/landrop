/**
 * Turning an operation request into the list of paths it touches, for §3.7's
 * audit log.
 *
 * This lived twice — once in `routes/ops.js` for the "accepted" entry and once
 * in `jobs/engine.js` for the "done" one — and the two had already drifted, so
 * fixing one left the other logging something different about the same
 * operation. One implementation, used by both.
 */

/**
 * @param {object} request an operation request body
 * @returns {Array<{ root: string, path: string }>}
 */
export function describePaths(request) {
  const refs = [];
  const push = (ref) => {
    if (ref?.root) refs.push({ root: ref.root, path: ref.path ?? '' });
  };

  if (Array.isArray(request?.src)) request.src.forEach(push);
  else push(request?.src);

  // mkdir, newfile and compress *name* what they create rather than pointing
  // at it, so recording the destination alone logs "something happened in this
  // folder" — the one thing an audit line must not say. Join the two so the
  // entry names the thing itself.
  if (request?.dest?.root && typeof request?.name === 'string' && request.name) {
    const parent = request.dest.path ? `${request.dest.path}/` : '';
    refs.push({ root: request.dest.root, path: `${parent}${request.name}` });
  } else {
    push(request?.dest);
  }

  // Rename is the same problem from the other side: `src` is where it was, and
  // without this the log never records where it went.
  if (request?.src?.root && typeof request?.newName === 'string' && request.newName) {
    const path = request.src.path ?? '';
    const cut = path.lastIndexOf('/');
    refs.push({
      root: request.src.root,
      path: `${cut >= 0 ? path.slice(0, cut + 1) : ''}${request.newName}`,
    });
  }

  return refs;
}
