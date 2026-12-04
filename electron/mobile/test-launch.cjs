"use strict";
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
// Explicit paired overrides run the normal child/IPC path with an isolated profile.
// Never infer a profile from a server override or touch the installed app's data.
function testLaunch(env, productionProfile) {
  const profile = env.LH_TEST_PROFILE, entry = env.LH_TEST_SERVER_ENTRY;
  if (!profile && !entry) return null;
  if (!profile || !entry || env.LH_DEV_URL || !path.isAbsolute(profile) || !path.isAbsolute(entry)) throw new Error('LH_TEST_PROFILE and LH_TEST_SERVER_ENTRY require absolute paths together, without LH_DEV_URL');
  const resolvedEntry = fs.realpathSync(entry);
  if (path.basename(resolvedEntry) !== 'server.js' || !fs.statSync(resolvedEntry).isFile()) throw new Error('Test server entry must be an existing standalone server.js');
  // Resolve existing ancestors to reject symlink aliases before creating anything.
  let parent = path.resolve(profile), suffix = [];
  while (!fs.existsSync(parent)) { suffix.unshift(path.basename(parent)); const next = path.dirname(parent); if (next === parent) throw new Error('Invalid test profile'); parent = next; }
  const resolvedProfile = path.join(fs.realpathSync(parent), ...suffix);
  const protectedPaths = [path.resolve(productionProfile), os.homedir(), path.parse(resolvedProfile).root];
  if (fs.existsSync(productionProfile)) protectedPaths.push(fs.realpathSync(productionProfile));
  if (protectedPaths.some(p => resolvedProfile === p || p.startsWith(`${resolvedProfile}${path.sep}`)) || [path.resolve(productionProfile), ...(fs.existsSync(productionProfile) ? [fs.realpathSync(productionProfile)] : [])].some(p => resolvedProfile.startsWith(`${p}${path.sep}`))) throw new Error('Test profile must be separate from installed app data');
  fs.mkdirSync(resolvedProfile, {recursive:true,mode:0o700});
  return {profile:resolvedProfile,entry:resolvedEntry};
}
module.exports = { testLaunch };
