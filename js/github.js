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
        content: utf8ToBase64('# Food library\n\nWritten by the Food Label Maker app. One JSON file per food in `foods/`.\n'),
        branch: this.branch,
      },
    });
  }

  // files: [{ path, content, encoding: 'utf-8' | 'base64' }] or [{ path, delete: true }]
  async commit(files, message) {
    for (let attempt = 0; attempt < 3; attempt++) {
      let parent = await this.head();
      if (!parent) { await this.initialise(); parent = await this.head(); }
      const parentCommit = await this.api(this.repoPath(`/git/commits/${parent}`));
      const tree = [];
      const shas = {};
      for (const f of files) {
        if (f.delete) { tree.push({ path: f.path, mode: '100644', type: 'blob', sha: null }); continue; }
        const blob = await this.api(this.repoPath('/git/blobs'), {
          method: 'POST',
          body: { content: f.content, encoding: f.encoding === 'base64' ? 'base64' : 'utf-8' },
        });
        tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
        shas[f.path] = blob.sha;
      }
      const newTree = await this.api(this.repoPath('/git/trees'), { method: 'POST', body: { base_tree: parentCommit.tree.sha, tree } });
      const commit = await this.api(this.repoPath('/git/commits'), { method: 'POST', body: { message, tree: newTree.sha, parents: [parent] } });
      try {
        await this.api(this.repoPath(`/git/refs/heads/${this.branch}`), { method: 'PATCH', body: { sha: commit.sha } });
        return { commit: commit.sha, shas };
      } catch (e) {
        // Someone else (another device) committed in between: rebuild on top.
        if (e.status === 422 && attempt < 2) continue;
        throw e;
      }
    }
    throw new GitHubError('Could not save after several tries.');
  }

  // Lists every file in the repo as { path, sha }.
  async listFiles() {
    const tip = await this.head();
    if (!tip) return [];
    const commit = await this.api(this.repoPath(`/git/commits/${tip}`));
    const tree = await this.api(this.repoPath(`/git/trees/${commit.tree.sha}?recursive=1`));
    return tree.tree.filter(e => e.type === 'blob').map(e => ({ path: e.path, sha: e.sha }));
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
  if (status === 401) return 'GitHub rejected the token. Check it in Settings (it may have expired).';
  if (status === 403) return `GitHub refused access: ${msg}. The token may lack "Contents: read and write" for this repo.`;
  if (status === 404) return 'GitHub repo not found. Check the owner and repo name, and that the token can access it.';
  return `GitHub error ${status}: ${msg}`;
}
