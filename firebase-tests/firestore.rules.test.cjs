const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  addDoc, writeBatch, serverTimestamp
} = require('firebase/firestore');

const projectId = 'demo-smart-campus';
let env;
let guest;
let student;
let admin;
let revoked;
const bundleContext = { window: {} };
vm.runInNewContext(readFileSync(resolve(__dirname, '../js/locations.js'), 'utf8'), bundleContext);
const bundledPins = JSON.parse(JSON.stringify(bundleContext.window.CAMPUS_LOCATIONS));
const pin = { ...bundledPins[0], id: 'test-pin' };
delete pin.photo;
delete pin.nearestNode;

function report(overrides = {}) {
  return {
    pinId: bundledPins[0].id,
    type: 'other',
    description: 'Local rules test',
    reportedBy: 'anonymous',
    timestamp: serverTimestamp(),
    status: 'open',
    ...overrides
  };
}
function pinRef(db, id = pin.id) {
  return doc(db, 'campusPins', id);
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: { rules: readFileSync(resolve(__dirname, '../firestore.rules'), 'utf8') }
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, 'admins', 'owner'), { active: true });
    await setDoc(doc(db, 'admins', 'revoked'), { active: false });
  });
  guest = env.unauthenticatedContext().firestore();
  student = env.authenticatedContext('student').firestore();
  admin = env.authenticatedContext('owner').firestore();
  revoked = env.authenticatedContext('revoked').firestore();
});
after(async () => { if (env) await env.cleanup(); });

test('owner can seed all 26 actual bundled pins in one atomic batch', async () => {
  assert.equal(bundledPins.length, 26);
  const batch = writeBatch(admin);
  for (const item of bundledPins) batch.set(pinRef(admin, item.id), item);
  await assertSucceeds(batch.commit());
  assert.equal((await getDocs(collection(guest, 'campusPins'))).size, 26);
});

test('public can read campus pins, but guest, student and revoked admin cannot modify them', async () => {
  const existingId = bundledPins[0].id;
  for (const db of [guest, student, revoked]) {
    await assertSucceeds(getDoc(pinRef(db, existingId)));
    await assertSucceeds(getDocs(collection(db, 'campusPins')));
    await assertFails(setDoc(pinRef(db), pin));
    await assertFails(updateDoc(pinRef(db, existingId), { nameEn: 'Unauthorized' }));
    await assertFails(deleteDoc(pinRef(db, existingId)));
  }
});

test('a client cannot grant or alter admin status, and role documents are private', async () => {
  await assertSucceeds(getDoc(doc(student, 'admins', 'student')));
  await assertSucceeds(getDoc(doc(admin, 'admins', 'owner')));
  await assertFails(getDoc(doc(guest, 'admins', 'owner')));
  await assertFails(getDoc(doc(student, 'admins', 'owner')));
  await assertFails(getDocs(collection(admin, 'admins')));
  await assertFails(setDoc(doc(student, 'admins', 'student'), { active: true }));
  await assertFails(updateDoc(doc(admin, 'admins', 'owner'), { active: false }));
  await assertFails(deleteDoc(doc(admin, 'admins', 'owner')));
});

test('admin can create, edit/move and delete; separate client sees persisted state', async () => {
  await assertSucceeds(setDoc(pinRef(admin), pin));
  assert.equal((await getDoc(pinRef(guest))).data().nameEn, pin.nameEn);
  await assertSucceeds(updateDoc(pinRef(admin), { nameEn: 'Updated Test Pin', lat: 26.1924 }));
  const freshClient = env.unauthenticatedContext().firestore();
  const updated = (await getDoc(pinRef(freshClient))).data();
  assert.equal(updated.nameEn, 'Updated Test Pin');
  assert.equal(updated.lat, 26.1924);
  await assertSucceeds(deleteDoc(pinRef(admin)));
  assert.equal((await getDoc(pinRef(freshClient))).exists(), false);
});

test('admin cannot save invalid or mismatched pin data', async () => {
  for (const invalid of [
    { ...pin, id: 'different-id' }, { ...pin, nameEn: '' },
    { ...pin, lat: 91 }, { ...pin, lng: '78.1' },
    { ...pin, category: 'unknown' }, { ...pin, visibleTiers: [1, 9] },
    { ...pin, visibleTiers: [1, 1] }, { ...pin, unexpectedField: true },
    { ...pin, photos: [42] }, { ...pin, photos: ['javascript:alert(1)'] },
    { ...pin, nameHi: false }, { ...pin, description: 'x'.repeat(2001) }
  ]) await assertFails(setDoc(pinRef(admin), invalid));
});

test('valid reports can be submitted with anonymous or authenticated identity', async () => {
  const a = await assertSucceeds(addDoc(collection(guest, 'pinReports'), report()));
  const b = await assertSucceeds(addDoc(collection(student, 'pinReports'), report({ reportedBy: 'student' })));
  for (const db of [guest, student, revoked]) {
    await assertFails(getDoc(doc(db, 'pinReports', a.id)));
    await assertFails(getDoc(doc(db, 'pinReports', b.id)));
    await assertFails(getDocs(collection(db, 'pinReports')));
    await assertFails(updateDoc(doc(db, 'pinReports', b.id), { status: 'closed' }));
    await assertFails(deleteDoc(doc(db, 'pinReports', b.id)));
  }
  const reports = await assertSucceeds(getDocs(collection(admin, 'pinReports')));
  assert.equal(reports.size, 2);
  await assertFails(updateDoc(doc(admin, 'pinReports', a.id), { status: 'closed' }));
});

test('invalid or forged reports are rejected', async () => {
  const invalid = [
    { reportedBy: 'owner' }, { pinId: 'nonexistent' }, { type: 'fake' },
    { description: 'x'.repeat(1001) }, { status: 'closed' },
    { timestamp: new Date(0) }, { extra: true }
  ];
  for (const changes of invalid) {
    await assertFails(addDoc(collection(guest, 'pinReports'), report(changes)));
  }
  await assertFails(addDoc(collection(student, 'pinReports'), report()));
});

test('all unspecified collections are closed, including for administrators', async () => {
  await assertFails(setDoc(doc(admin, 'other', 'x'), { hello: 'world' }));
  await assertFails(getDoc(doc(guest, 'other', 'x')));
});
