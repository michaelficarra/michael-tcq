// Somebody new to TCQ opens the link to a meeting on their phone, and is asked
// to sign in. For most participants this is the first page that they ever see.

export default {
  name: 'newcomer',
  device: 'phone',

  async run({ page, meeting, signOut, navigate }) {
    await signOut();
    await navigate('sign-in', meeting.path);
    await page.locator('::-p-text(Sign in)').wait();
  },
};
