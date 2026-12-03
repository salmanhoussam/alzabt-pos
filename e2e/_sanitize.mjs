/**
 * Text kept on disk by the Store UAT E2E runner is sanitized: the account's profile path, its AppData paths, the user
 * name and the computer name are replaced. Pure; imported by the runner and by the unit pins.
 */
import { userInfo } from "node:os";

/** Replaces the account's profile path, user name and computer name in text kept on disk. */
export function sanitize(text, env = process.env, user = userInfo().username) {
  let t = String(text);
  const swaps = [
    [env.USERPROFILE, "%USERPROFILE%"],
    [env.LOCALAPPDATA, "%LOCALAPPDATA%"],
    [env.APPDATA, "%APPDATA%"],
    [env.COMPUTERNAME, "<host>"],
    [user, "<user>"],
  ].filter(([v]) => typeof v === "string" && v.length >= 3);
  for (const [v, r] of swaps) {
    t = t.split(v).join(r).split(v.replace(/\\/g, "/")).join(r);
  }
  return t;
}

