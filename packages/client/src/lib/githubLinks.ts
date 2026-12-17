/**
 * Match a "naked" GitHub issue or PR URL — `https://github.com/<org>/
 * <repo>/(issues|pull)/<number>` with an optional trailing `/`, query,
 * or fragment. Deeper paths like `/files` or `/commits/...` are left
 * alone, since they reference a sub-view of the issue/PR rather than
 * the issue/PR itself.
 */
const GITHUB_ISSUE_PR_RE = /^https?:\/\/github\.com\/([^/?#]+)\/([^/?#]+)\/(?:issues|pull)\/(\d+)\/?(?:[?#]|$)/;

/**
 * If a link's text is its own URL (i.e. the source was an autolink or
 * `[url](url)`), and that is a GitHub issue/PR, the canonical short form to show
 * in its place, `org/repo#1234`; otherwise null. Links whose author chose
 * explicit text (`[some PR](url)`, `[#123](url)`) keep that text.
 */
export function githubShortlink(href: string, text: string): string | null {
  const match = text === href && href.match(GITHUB_ISSUE_PR_RE);
  return match ? `${match[1]}/${match[2]}#${match[3]}` : null;
}
