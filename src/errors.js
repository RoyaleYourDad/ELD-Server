// An error whose message is safe and useful to show to the person.
export class Oops extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export const need = (condition, message, status = 400) => {
  if (!condition) throw new Oops(status, message);
};
