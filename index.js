/**
 * Cloud Functions برای چت کامل (LiveKit token + حذف داده کاربر)
 *
 * نصب:
 *   cd functions
 *   npm install
 *   firebase deploy --only functions
 *
 * متغیرهای محیطی مورد نیاز:
 *   LIVEKIT_API_KEY
 *   LIVEKIT_API_SECRET
 *   LIVEKIT_URL   (مثلاً wss://your-project.livekit.cloud)
 */

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { AccessToken } = require('livekit-server-sdk');

admin.initializeApp();

/**
 * گرفتن توکن LiveKit برای تماس گروهی
 * ورودی: { roomName: string, displayName: string }
 */
exports.getLiveKitToken = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'باید وارد شده باشی');
  }

  const roomName = (data.roomName || '').toString().slice(0, 64);
  const displayName = (data.displayName || context.auth.token.name || 'User').toString().slice(0, 64);

  if (!roomName) {
    throw new functions.https.HttpsError('invalid-argument', 'roomName لازم است');
  }

  const apiKey = process.env.LIVEKIT_API_KEY || functions.config().livekit?.api_key;
  const apiSecret = process.env.LIVEKIT_API_SECRET || functions.config().livekit?.api_secret;
  const url = process.env.LIVEKIT_URL || functions.config().livekit?.url;

  if (!apiKey || !apiSecret || !url) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'LiveKit تنظیم نشده. LIVEKIT_API_KEY / SECRET / URL را ست کن.'
    );
  }

  const at = new AccessToken(apiKey, apiSecret, {
    identity: context.auth.uid,
    name: displayName,
  });
  at.addGrant({
    roomJoin: true,
    room: roomName,
    canPublish: true,
    canSubscribe: true,
  });

  const token = await at.toJwt();
  return { token, url };
});

/**
 * حذف داده‌های کاربر از Firestore (قبل از حذف حساب)
 */
exports.deleteUserData = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'باید وارد شده باشی');
  }

  const uid = context.auth.uid;
  const db = admin.firestore();

  // حذف توکن‌های FCM
  const tokensSnap = await db.collection('users').doc(uid).collection('tokens').get();
  const batch = db.batch();
  tokensSnap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();

  // حذف سند کاربر
  await db.collection('users').doc(uid).delete().catch(() => {});

  // حذف presence در اتاق‌ها سخت است (نیاز به query روی همه rooms دارد)
  // در کلاینت هم تلاش می‌شود؛ اینجا فقط user doc را پاک می‌کنیم.

  return { ok: true };
});
