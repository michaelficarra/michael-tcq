import type { RequestHandler } from 'express';

// Returns the SHA1 of the deployed commit, injected via GIT_SHA by
// scripts/deploy.sh. When absent (local dev, tests, any non-deployed run),
// respond 204 to signal "no deployed commit applies here".
//
// JSON responses also include `revision`, the per-deploy identifier from the
// K_REVISION env var, which scripts/deploy.sh also sets (the name is borrowed
// from Cloud Run, which injected it automatically). The client polls this to
// detect that a redeploy has happened since it connected, and the deploy
// script polls it to confirm the new revision is up. `revision` changes on
// every deploy even when the commit doesn't (e.g. a configuration change with
// the same image), which `sha` would miss.
export const versionHandler: RequestHandler = (req, res) => {
  const sha = process.env.GIT_SHA;
  if (sha == null || sha === '') {
    res.status(204).send();
    return;
  }
  // Plain text is the default; upgrade to JSON only when the client's Accept
  // header ranks application/json above text/plain. req.accepts returns the
  // first type from the list when the client has no preference (e.g. */* or
  // missing Accept), so text/plain wins by default.
  if (req.accepts(['text/plain', 'application/json']) === 'application/json') {
    const revision = process.env.K_REVISION ?? null;
    res.json({ sha, revision });
    return;
  }
  res.type('text/plain').send(sha);
};
