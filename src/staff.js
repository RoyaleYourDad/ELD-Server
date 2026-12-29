// Who is asking, when the request comes from the extension. Marks, checks and
// notes belong to a person, proven by the Rtelogs sign-in the server saved.
import { findByEmail, isEmail } from './people.js';
import { session } from './portal.js';
import { sameText } from './auth.js';
import { settings } from './settings.js';
import { Oops, need } from './errors.js';

export const keyIsRight = (req) => Boolean(settings.accessKey) && sameText(req.get('x-access-key'), settings.accessKey);

// The person whose Rtelogs sign-in this request carries, or null.
export function signedInPerson(req) {
  const email = (req.get('x-lr-email') || '').trim().toLowerCase();
  const saved = email && session(email);
  return saved && !saved.expired_at && sameText(req.get('x-lr-token'), saved.token) ? findByEmail(email, 'rtelogs') || null : null;
}

export function staff(req) {
  const email = (req.get('x-lr-email') || '').trim().toLowerCase();
  need(isEmail(email), 'Missing or invalid x-lr-email header.');
  const source = (req.get('x-lr-source') || '').trim().toLowerCase() === 'zms' ? 'zms' : 'rtelogs';
  let known = settings.marksOpen;
  if (source === 'zms') {
    // ZMS sign-ins cannot be verified. The person proves who they are with their
    // own Rtelogs sign-in instead, or the extension knows the shared access key.
    const person = findByEmail(email, 'zms');
    const saved = person?.email && session(person.email);
    known ||= person && (keyIsRight(req) || (saved && sameText(req.get('x-rtelogs-token'), saved.token)));
  }
  if (!known) {
    const saved = session(email);
    if (!saved && source === 'zms') {
      throw findByEmail(email, 'zms') ? new Oops(403, 'ZMS reviews are saved after this person opens Rtelogs once in the same browser.')
        : new Oops(404, 'This ZMS email is not on the team list. Add it on the Team page.');
    }
    if (!saved) throw new Oops(404, 'Unknown employee email.');
    if (!sameText(req.get('x-lr-token'), saved.token)) throw new Oops(403, 'Sign-in mismatch. Open Rtelogs once so the extension can sign in again.');
  }
  return { email, source };
}
