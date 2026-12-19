// Reads and writes the food library in a GitHub repository.
//
// Layout of the data repo:
//   foods/<id>.json        one file per food (the source of truth)
//   photos/<id>/<n>.jpg    optional label photos
//   library.csv            all foods in one table, rewritten on every save
//
// Each save is a single commit, built with Git's data API (blobs -> tree ->
// commit -> move the branch).

const API = 'https://api.github.com';

export function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export class GitHubError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export class GitHubStore {
  constructor({ owner, repo, branch, token }) {
    this.owner = (owner || '').trim();
    this.repo = (repo || '').trim();
    this.branch = (branch || 'main').trim();
    this.token = (token || '').trim();
  }

  get configured() { return Boolean(this.owner && this.repo && this.token); }

  async api(path, { method = 'GET', body } = {}) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).message || msg; } catch { /* keep */ }
      throw new GitHubError(friendly(res.status, msg), res.status);
    }
    return res.status === 204 ? null : res.json();
  }

  repoPath(rest = '') { return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${rest}`; }

  // Checks the token and repo, and reports whether the repo is private.
  async check() {
    const info = await this.api(this.repoPath());
    return {
      private: info.private,
      canWrite: info.permissions ? Boolean(info.permissions.push) : null,
      defaultBranch: info.default_branch,
    };
  }

  // Returns the commit SHA at the tip of the branch, or null for an empty repo.
  async head() {
    try {
      const ref = await this.api(this.repoPath(`/git/ref/heads/${this.branch}`));
      return ref.object.sha;
    } catch (e) {
      if (e.status === 404 || e.status === 409) return null;
      throw e;
    }
  }

  // An empty repo has no branch to build on, so make a first commit.
  async initialise() {
    await this.api(this.repoPath('/contents/README.md'), {
      method: 'PUT',
      body: {
        message: 'Start food library',
        content: utf8ToBase64('# Food library\n\nWritten by the Food Tracker app.\n\n- `foods/`: one JSON file per food\n- `log/`: food diary and weigh-ins, one file per month\n- `settings/`: profile and goals\n- `history/`: imported MacroFactor data\n'),
        branch: this.branch,
      },
    });
  }

  // files: [{ path, content, encoding: 'utf-8' | 'base64' }] or [{ path, delete: true }],
  // or an async function (remoteFiles) => files that is called again on every
  // attempt with the repo's current file list. Use the function form when the
  // content depends on what's in the repo (e.g. merging a month's log), so a
  // save made by another device in between is merged instead of overwritten.
  // Returns null when the function returns no files.
  async commit(filesOrFn, message) {
    for (let attempt = 0; attempt < 4; attempt++) {
      let parent = await this.head();
      if (!parent) { await this.initialise(); parent = await this.head(); }
      const parentCommit = await this.api(this.repoPath(`/git/commits/${parent}`));
      let files = filesOrFn;
      if (typeof filesOrFn === 'function') {
        files = await filesOrFn(await this.treeFiles(parentCommit.tree.sha));
        if (!files || !files.length) return null;
      }
      const tree = [];
      for (const f of files) {
        if (f.delete) { tree.push({ path: f.path, mode: '100644', type: 'blob', sha: null }); continue; }
        if (f.encoding === 'base64') {
          const blob = await this.api(this.repoPath('/git/blobs'), { method: 'POST', body: { content: f.content, encoding: 'base64' } });
          tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
        } else {
          // Text files go straight into the tree: one request for any number of files.
          tree.push({ path: f.path, mode: '100644', type: 'blob', content: f.content });
        }
      }
      const newTree = await this.api(this.repoPath('/git/trees'), { method: 'POST', body: { base_tree: parentCommit.tree.sha, tree } });
      const commit = await this.api(this.repoPath('/git/commits'), { method: 'POST', body: { message, tree: newTree.sha, parents: [parent] } });
      try {
        await this.api(this.repoPath(`/git/refs/heads/${this.branch}`), { method: 'PATCH', body: { sha: commit.sha } });
        return { commit: commit.sha, tree: newTree.sha };
      } catch (e) {
        // Another device saved in between: start again from its commit.
        if (e.status === 422 && attempt < 3) continue;
        throw e;
      }
    }
    throw new GitHubError('Could not save after several tries.');
  }

  async treeFiles(treeSha) {
    const tree = await this.api(this.repoPath(`/git/trees/${treeSha}?recursive=1`));
    return tree.tree.filter(e => e.type === 'blob').map(e => ({ path: e.path, sha: e.sha }));
  }

  // Lists every file in the repo as { path, sha }.
  async listFiles() {
    const tip = await this.head();
    if (!tip) return [];
    const commit = await this.api(this.repoPath(`/git/commits/${tip}`));
    return this.treeFiles(commit.tree.sha);
  }

  async blobText(sha) {
    const blob = await this.api(this.repoPath(`/git/blobs/${sha}`));
    return base64ToUtf8(blob.content);
  }

  async blobBase64(sha) {
    const blob = await this.api(this.repoPath(`/git/blobs/${sha}`));
    return blob.content.replace(/\s/g, '');
  }
}

function friendly(status, msg) {
  if (status === 401) return 'GitHub rejected the token. Check it in Settings (it may have expired or been deleted).';
  if (status === 403) return `GitHub refused access: ${msg}. The token may lack "Contents: read and write" for this repo.`;
  if (status === 404) return 'GitHub repo not found. Check the owner and repo name, and that the token can access it.';
  return `GitHub error ${status}: ${msg}`;
}
