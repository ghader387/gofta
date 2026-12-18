# 💬 چت کامل — اپ شبیه واتساپ

اپ چت کامل با رابط فارسی (RTL)، پشتیبانی از پیام متنی/عکس/فایل/ویس، ری‌اکشن، ریپلای، جستجو، تم تاریک، حضور آنلاین، چت خصوصی، تماس صوتی و تصویری (WebRTC)، تماس گروهی (LiveKit)، اعلان پوش (FCM) و حالت آفلاین با صف آپلود.

---

## ویژگی‌ها

| ویژگی | توضیح |
|--------|--------|
| ورود | Google / ایمیل+پسورد / ناشناس |
| پیام‌ها | متن، عکس (فشرده)، فایل، ویس، سیستم |
| تعامل | ریپلای، ری‌اکشن، ویرایش/حذف پیام خود |
| حضور | آنلاین، تایپینگ، تیک خوانده‌شدن |
| تماس ۱ به ۱ | صوتی و تصویری با WebRTC + STUN/TURN |
| تماس گروهی | LiveKit (نیاز به Cloud Function) |
| اشتراک صفحه | در تماس تصویری |
| ضبط تماس | ذخیره لوکال |
| PWA | نصب روی موبایل/دسکتاپ |
| آفلاین | صف رسانه‌ها با IndexedDB |
| دعوت | لینک اتاق + mailto |
| خروجی | دانلود JSON تاریخچه اتاق |

---

## ساختار پروژه

```
whatsapp-like-chat/
├── public/
│   ├── index.html              # اپ اصلی
│   ├── manifest.json           # PWA
│   ├── icon.svg                # آیکون
│   ├── firebase-messaging-sw.js
│   └── (اختیاری) icon-192.png / icon-512.png
├── functions/
│   ├── index.js                # getLiveKitToken + deleteUserData
│   └── package.json
├── firebase.json
├── firestore.rules
├── storage.rules
├── firestore.indexes.json
└── README.md
```

---

## راه‌اندازی سریع

### ۱. ساخت پروژه Firebase

1. به [Firebase Console](https://console.firebase.google.com) برو و پروژه بساز.
2. **Authentication** را فعال کن:
   - Google
   - Email/Password
   - Anonymous (اختیاری)
3. **Firestore Database** را در حالت production بساز و قوانین `firestore.rules` را deploy کن.
4. **Storage** را فعال کن و قوانین `storage.rules` را بگذار.
5. **Cloud Messaging** را فعال کن و یک **Web Push certificate** (VAPID key) بساز.
6. در Project Settings → Your apps یک **Web app** اضافه کن و کانفیگ را کپی کن.

### ۲. قرار دادن کانفیگ در کد

در دو فایل این مقادیر را جایگزین کن:

- `public/index.html` (بخش `firebaseConfig` و `VAPID_KEY`)
- `public/firebase-messaging-sw.js` (همان `firebaseConfig`)

```js
const firebaseConfig = {
  apiKey: "...",
  authDomain: "....firebaseapp.com",
  projectId: "...",
  storageBucket: "....appspot.com",
  messagingSenderId: "...",
  appId: "..."
};
const VAPID_KEY = "BKxxxx..."; // از Cloud Messaging → Web configuration
```

### ۳. دامنه مجاز

در Authentication → Settings → Authorized domains دامنهٔ هاستینگ خودت (مثلاً `your-project.web.app`) را اضافه کن.

### ۴. Deploy با Firebase CLI

```bash
npm install -g firebase-tools
firebase login
firebase use YOUR_PROJECT_ID

# قوانین
firebase deploy --only firestore:rules,storage

# هاستینگ
firebase deploy --only hosting
```

بعد از deploy، آدرس `https://YOUR_PROJECT.web.app` را باز کن.

---

## تماس گروهی (LiveKit) — اختیاری

اگر فقط چت و تماس ۱ به ۱ می‌خواهی، این بخش لازم نیست.

1. در [LiveKit Cloud](https://cloud.livekit.io) حساب بساز و پروژه بساز.
2. API Key و Secret و URL (`wss://...`) را بردار.
3. Functions را آماده کن:

```bash
cd functions
npm install
```

4. متغیرها را ست کن (یکی از دو روش):

```bash
# روش جدید (recommended)
firebase functions:secrets:set LIVEKIT_API_KEY
firebase functions:secrets:set LIVEKIT_API_SECRET
# و در کد از process.env استفاده می‌شود؛ یا:
firebase functions:config:set livekit.api_key="..." livekit.api_secret="..." livekit.url="wss://...."
```

5. Deploy:

```bash
firebase deploy --only functions
```

در `index.html` قبلاً `getLiveKitToken` و SDK LiveKit از CDN لود شده است.

---

## اجرا بدون Firebase Hosting (لوکال)

چون اپ از CDNهای Firebase و LiveKit استفاده می‌کند، می‌توانی فقط پوشه `public` را با هر استاتیک‌سرور سرو کنی:

```bash
npx serve public
# یا
python -m http.server 8080 --directory public
```

توجه: برای Auth و Storage و Firestore باید کانفیگ واقعی گذاشته باشی و دامنه `localhost` در Authorized domains باشد.

---

## نکات امنیتی

- قوانین Firestore و Storage نمونه هستند؛ برای production دقیق‌تر کن (مثلاً محدودیت اندازه پیام، rate limit).
- TURN رایگان (`openrelay.metered.ca`) برای تست است؛ برای production سرور TURN خودت بگیر.
- VAPID و API Key در کلاینت دیده می‌شوند — طبیعی است؛ امنیت با Rules و Auth است.
- برای حذف کامل پیام‌های کاربر در همه اتاق‌ها به Cloud Function سنگین‌تر نیاز داری.

---

## آیکون‌های PNG (اختیاری)

`manifest.json` به `icon-192.png` و `icon-512.png` اشاره می‌کند. اگر نداری فقط SVG کافی است؛ یا با هر ابزار SVG را به PNG تبدیل کن و در `public/` بگذار.

---

## لایسنس

کد نمونه آموزشی است. آزاد برای استفاده شخصی و تجاری با مسئولیت خودت (Firebase و LiveKit هزینه‌های خود را دارند).

---

**ساخته‌شده برای گیت‌هاب** — بعد از clone فقط کانفیگ Firebase را پر کن و deploy کن.

---

## دیباگ Service Worker

### پیش‌نیازها
1. **HTTPS** یا **localhost** (بدون این‌ها `PushManager` و SW محدود می‌شوند)
2. کانفیگ یکسان در `public/index.html` و `public/firebase-messaging-sw.js`
3. `VAPID_KEY` واقعی در `index.html`
4. اجازه Notification = granted

### Chrome DevTools
1. باز کردن اپ → `F12`
2. تب **Application** → **Service Workers**
   - باید `firebase-messaging-sw.js` با status **activated** باشد
3. تب **Console**
   - لاگ‌های `[SW …]` از خود ورکر
   - لاگ‌های `[SW] registered` / `[FCM] token:` از صفحه
4. برای اجبار به آپدیت: در Application → Service Workers → **Update** یا **Unregister** بعد رفرش
5. `chrome://serviceworker-internals/` برای جزئیات بیشتر

### تست سریع از Console صفحه
```js
// وضعیت ثبت
navigator.serviceWorker.getRegistration().then(r => console.log(r))

// پینگ به SW
navigator.serviceWorker.controller?.postMessage({ type: 'PING' })
// باید [SW] PONG در کنسول بیاید

// وضعیت دیباگ
navigator.serviceWorker.controller?.postMessage({ type: 'DEBUG_STATUS' })
```

### خطاهای رایج
| علامت | علت محتمل |
|--------|-----------|
| SW failed / 404 | مسیر `./firebase-messaging-sw.js` اشتباه یا deploy نشده |
| config PLACEHOLDER | apiKey هنوز `YOUR_API_KEY` است |
| no PushManager | سایت روی HTTP غیر localhost است |
| getToken خالی / error | VAPID اشتباه یا دامنه در Firebase مجاز نیست |
| notification در foreground هست ولی background نه | فقط `onBackgroundMessage` وقتی تب در پس‌زمینه است صدا زده می‌شود |
| دو نسخه SW | Unregister + hard refresh (Ctrl+Shift+R) |

### خاموش کردن لاگ verbose
در `firebase-messaging-sw.js` مقدار `DEBUG` را `false` کن.

---

## راه‌اندازی احراز هویت Firebase

### ۱. ساخت پروژه
1. به [Firebase Console](https://console.firebase.google.com) برو
2. پروژه جدید بساز → Web App اضافه کن
3. مقدار `firebaseConfig` را کپی کن در:
   - `public/index.html`
   - `public/firebase-messaging-sw.js` (همان apiKey و …)

### ۲. فعال‌سازی روش‌های ورود
**Authentication → Sign-in method:**

| روش | وضعیت پیشنهادی |
|-----|----------------|
| Email/Password | فعال |
| Google | فعال + پشتیبانی Web |
| Anonymous | فعال (برای مهمان) |

### ۳. دامنه مجاز
**Authentication → Settings → Authorized domains**  
`localhost` و دامنهٔ deploy (مثلاً `xxx.web.app`) را اضافه کن.

### ۴. قالب ایمیل (اختیاری)
Templates را برای Verification و Password reset به فارسی تنظیم کن.  
کد اپ `auth.languageCode = 'fa'` را ست می‌کند.

### ۵. قابلیت‌های پیاده‌شده در اپ
- ورود / ثبت‌نام با ایمیل و پسورد
- ورود با Google (Popup + Redirect)
- ورود ناشناس (مهمان)
- اتصال حساب مهمان به ایمیل (`linkWithCredential`)
- فراموشی پسورد
- ارسال تأیید ایمیل + ارسال مجدد
- ماندگاری نشست (`browserLocalPersistence`)
- پیام خطای فارسی

### ۶. قوانین امنیتی
فقط کاربر لاگین‌شده به Firestore/Storage دسترسی دارد (طبق `firestore.rules` و `storage.rules`).

---

## حریم خصوصی و استفاده در ایران

### رمزنگاری سرتاسری (E2E)
- **متن پیام‌ها** قبل از ارسال با AES-GCM روی دستگاه رمز می‌شود.
- روی Firestore فقط `ciphertext` + `iv` ذخیره می‌شود — متن خام عمداً ارسال نمی‌شود.
- کلید از «رمز مشترک اتاق» با PBKDF2 ساخته می‌شود و **هرگز به سرور فرستاده نمی‌شود**.
- در چت: نوار 🔒 و دکمه **تنظیم رمز اتاق** — همه اعضا باید همان رمز را داشته باشند.

### چه چیزی هنوز رمز نیست؟
- لینک عکس/ویدیو/فایل در Firebase Storage (محتوای باینری قابل دسترسی با URL)
- متادیتا: uid، زمان، نام اتاق
- سیگنال تماس WebRTC

### تعهد طراحی این پروژه
- بدون SDK تبلیغات / آنالیتیکس شخص ثالث در فرانت
- بدون فروش داده
- امکان حذف حساب در پروفایل

### هشدار زیرساخت ایران
واتساپ فیلتر است؛ **Firebase / Google هم ممکن است ناپایدار یا فیلتر باشد**.
برای استفاده پایدار مردمی در بلندمدت:
1. دامنه و هاست در دسترس داخل ایران یا با CDN مقاوم
2. یا مهاجرت تدریجی به سرور خودمیزبان (Matrix/Snikket، یا بک‌اند اختصاصی)
3. این اپ فعلاً PWA است — از مرورگر «افزودن به صفحه اصلی» نصب می‌شود

### حداقل برای استفاده واقعی با دوستان
1. کانفیگ Firebase + فعال‌سازی Auth/Firestore/Storage  
2. `firebase deploy --only firestore:rules,storage`  
3. HTTPS (Hosting یا دامنه خودتان)  
4. یک **رمز اتاق مشترک** بین اعضا  
