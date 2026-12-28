// Who is asking, when the request comes from the extension. Marks, checks and
// notes belong to a person, proven by the Rtelogs sign-in the server saved.
import { findByEmail, isEmail } from './people.js';
import { session } from './portal.js';
import { sameText } from './auth.js';
import { settings } from './settings.js';
import { Oops, need } from './errors.js';

export const keyIsRight = (req) => Boolean(settings.accessKey) && sameText(req.get('x-access-key'), settings.accessKey);

export function staff(req) {
  const email = (req.get('x-lr-email') || '').trim().toLowerCase();
  need(isEmail(email), 'Missing or invalid x-lr-email header.');
  const source = (req.get('x-lr-source') || '').trim().toLowerCase() === 'zms' ? 'zms' : 'rtelogs';
  // ZMS sign-ins cannot be verified, so ZMS needs the shared access key.
  const known = settings.marksOpen || (source === 'zms' && keyIsRight(req) && findByEmail(email, 'zms'));
  if (!known) {
    const saved = session(email);
    if (!saved) throw new Oops(404, 'Unknown employee email.');
    if (!sameText(req.get('x-lr-token'), saved.token)) throw new Oops(403, 'Sign-in mismatch. Open Rtelogs once so the extension can sign in again.');
  }
  return { email, source };
}
