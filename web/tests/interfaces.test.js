import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as unlock from '../src/unlock/unlock.js';
import * as profiles from '../src/profiles/profiles.js';
import * as db from '../src/storage/db.js';
import { NotImplementedError } from '../src/core/errors.js';

test('unlock: Schnittstelle vollständig, Platzhalter melden NotImplemented', async () => {
  for (const fn of ['getUnlockStatus', 'checkForUpdate', 'downloadPackage', 'unlockPackage', 'readContainer']) {
    assert.equal(typeof unlock[fn], 'function', fn);
  }
  const status = await unlock.getUnlockStatus();
  assert.equal(status.unlocked, false);
  assert.equal(status.reason, 'first-run');
  assert.ok(unlock.PACKAGE_STATES.includes(status.state));
  await assert.rejects(unlock.unlockPackage('dummy'), NotImplementedError);
});

test('profiles: Schnittstelle vollständig', async () => {
  for (const fn of ['listProfiles', 'createProfile', 'unlockProfile', 'lockProfile', 'changePassphrase', 'deleteProfile']) {
    assert.equal(typeof profiles[fn], 'function', fn);
  }
  assert.deepEqual(await profiles.listProfiles(), []);
  assert.equal(profiles.profileDbName('abc'), 's4vj-p-abc');
  assert.throws(() => profiles.profileDbName(''), TypeError);
  await assert.rejects(profiles.createProfile({ displayName: 'Test', passphrase: 'dummy' }), NotImplementedError);
});

test('storage: Store-Namen gemäß Konzept §3.2', () => {
  assert.equal(db.CORE_DB_NAME, 's4vj-core');
  assert.deepEqual([...db.CORE_STORES], ['meta', 'deviceKeys', 'packages', 'containers', 'grants', 'profiles']);
  assert.deepEqual([...db.PROFILE_STORES], ['keyring', 'progress', 'settings', 'journal', 'snapshots', 'meta']);
});
