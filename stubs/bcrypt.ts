// STUB for 'bcrypt' (native module). auth.service.ts imports it for user
// password hashing, which only the Postiz web app uses. The providers here
// (Skool) only call AuthService.fixedEncryption/fixedDecryption/verifyJWT,
// so the native module is not shipped. Calling these is a programming error.
const unavailable = (): never => {
  throw new Error('bcrypt is not available in the Bo dang bai');
};

export const hashSync = unavailable;
export const compareSync = unavailable;
export default { hashSync, compareSync };
