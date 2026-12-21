# DilSe Backend

DilSe dating app ka asli backend. **Koi dependency nahi** — sirf Node.js chahiye
(version 22.5 ya usse naya; Node 24 par test hua hai). Data ek SQLite file mein
save hota hai. Abhi sab free hai, membership baad mein plan hoga.

Live app: https://dilse-backend-p768.onrender.com — yahi link kholne par app
(`public/index.html`) bhi yahi server deta hai aur API bhi yahi hai.
Note: Render free hosting par server kuch der idle rehne par so jata hai
(pehli request par jaagne mein ~40 second lag sakte hain) aur database
`/tmp` mein hai, isliye restart/redeploy par data reset ho sakta hai.
Asli launch se pehle permanent disk/paid hosting lagegi.

## Apne computer par chalao (local test)

```bash
cd dating-app-backend
node server.js
# DilSe backend chal raha hai: http://0.0.0.0:8787
```

Test chalana ho to:

```bash
node test/e2e.js    # 84 checks: register, profile photo upload, gender-aware demo match/chat, block, Profile ID, prefs, spotlight, biodata, kundli, delete
```

## Settings (env vars)

| Naam | Matlab | Default |
|---|---|---|
| `PORT` | Server kis port par chalega (hosting wale khud dete hain) | `8787` |
| `HOST` | Bind address | `0.0.0.0` |
| `DB_PATH` | SQLite file kahan save hogi | `./data/dilse.db` |
| `SESSION_DAYS` | Login kitne din chalega (cookie + token) | `90` |
| `CORS_ORIGIN` | Kaunsi website/app API use kar sakti hai | `*` (sab) |

## API list

Sab jawab JSON mein aate hain: `{ ok: true, ... }` ya galti par
`{ ok: false, error: "..." }`. Login ke baad har request mein header bhejo:
`Authorization: Bearer <token>`

| Method + rasta | Kaam |
|---|---|
| `GET /api/health` | Server zinda hai ya nahi |
| `POST /api/auth/register` | Naya account — `{identifier (email ya mobile), password, age}`; **18+ zaroori** |
| `POST /api/auth/login` | Login — `{identifier, password}` → token + profile |
| `POST /api/auth/logout` | Logout (token band) |
| `GET /api/me` | Mera account + profile |
| `DELETE /api/me` | Mera account aur saara data hamesha ke liye delete |
| `PUT /api/profile` | Profile banao/badlo — `{name, age, gender (Ladka/Ladki/Other), city, area, bio, interests[], looking, work, visible, photo}`; photo JPEG/PNG/WebP data URL, max 200 KB |
| `GET /api/profile` | Meri profile |
| `GET /api/discover?city=&gender=&looking=&minAge=&maxAge=&limit=` | Naye log dekho (khud ko, swipe kiye hue aur block wale nahi dikhte) |
| `POST /api/swipe` | `{targetId, action: like/pass/super}` → dono ne pasand kiya to `matched: true` |
| `GET /api/liked-you` | Tumhe pasand karne wale (abhi labelled demo profiles) |
| `GET /api/matches` | Mere matches + aakhri message |
| `GET /api/matches/:id/messages` | Match ke saath chat padho |
| `POST /api/matches/:id/messages` | Message bhejo — `{text}` (sirf match ke saath) |
| `POST /api/report` | Profile report karo — `{targetId, reason}` |
| `POST /api/block` / `POST /api/unblock` | Block / unblock karo — `{targetId}` |
| `GET/PUT /api/partner-preferences` | Partner pasand — `{minAge, maxAge, city, gender, looking}`; discover mein apne aap lagti hai |
| `GET /api/profile-by-id/DS123456` | Profile ID se profile dhoondho |
| `POST /api/spotlight` | 24 ghante profile upar — abhi bilkul free |
| `GET /api/biodata` | Apna biodata text (share karne ke liye) |
| `GET /api/kundli/:targetId` | Basic/fun guna score /36 (asli kundli milan nahi) |

Har user ko ek **Profile ID** milti hai (jaise `DS123456`) — register/login/profile
jawab mein `profileCode` aata hai. Register/profile mein `dob` (janam tareekh)
bhej sakte ho, umar usi se gin li jati hai (18+ check wahi). Profile mein
`avatar` style key aur asli profile `photo` bhi save hoti hai. Photo na ho to Ladies/Gents image dikhti hai.

## User app flow (login + registration + side menu)

- **Welcome screen:** wallpaper hero + DilSe logo + Mobile/Google/Facebook/
  Instagram/Apple/Email login button + "Naya account banao".
- **Registration step-by-step:** mobile number (IN +91) ya email → password →
  naam → janam tareekh (18+) → gender/kya dhoondh rahe ho → sheher/area/kaam →
  asli photo upload (ya Ladies/Gents image) → interests + bio. Upar progress bar, peeche ka
  button, har step par Hinglish validation.
- **Login:** mobile number → password → seedha app. Email wala rasta bhi hai.
- **Profile tab:** asli photo, profile-complete %, Complete profile, Membership /
  Photo insights / Safety tabs, Spotlight + Super Like cards, "Abhi sab free hai"
  membership card aur shamil suvidhaon ki list. Bottom nav: Profile, Discover,
  People, Liked You, Chats.
- **Side menu (☰):** photo/avatar, naam, Profile ID, "Membership — Abhi sab
  FREE hai" banner, phir Edit Profile, Biodata, Partner Preferences, Search
  by Profile ID, Spotlight, Kundli Matches, Account & Settings, Safety
  Centre, Help & Support, Success Stories (demo kahaniyan, labelled).

## Live karne ke steps (asli users ke liye)

Backend ban gaya hai, lekin **internet par chalane ke liye ek hosting account
Gajender ko khud banana hoga** — koi aur uske naam par account nahi bana sakta.
Free ya saste options (kisi ek ko chuno):

1. **Render** (render.com) — free web service milti hai, lekin free plan par
   disk permanent nahi hoti: server restart hone par SQLite data ud sakta hai.
   Chhote test ke liye theek, asli launch ke liye paid disk ya alag database lagega.
2. **Railway** (railway.app) / **Fly.io** (fly.io) — chhota paid plan, volume
   (permanent disk) milta hai, SQLite file safe rehti hai.
3. **Apna VPS** (jaise Hostinger / DigitalOcean / Hetzner ka chhota server) —
   sabse zyada control; `node server.js` ko `systemd` ya `pm2` se chalao,
   saamne HTTPS ke liye Caddy/Nginx lagao.

Deploy ke baad:

1. Hosting se mila hua URL note karo, jaise `https://dilse-backend.onrender.com`
2. `GET <URL>/api/health` khol kar dekho — `{"ok":true,...}` aana chahiye.
3. App ko ye URL batao (neeche "App ko backend se jodna" dekho).
4. `DB_PATH` ko permanent disk wali jagah par rakho aur us file ka backup
   time-time par lete raho — saare users ka data usi ek file mein hai.

**Zaroori:** App hamesha **HTTPS** wale URL se hi jodo, taaki password aur
chat raste mein koi na padh sake.

## App ko backend se jodna

`dating-app-live.html` (aur usse bana APK) backend ka URL is order mein dhoondhta hai:

1. Link mein `?api=https://tumhara-backend-url` (sabse upar)
2. `window.DILSE_API` (HTML mein set kiya gaya)
3. Phone/browser mein save kiya gaya `dilse_api` (localStorage)
4. Agar page khud `localhost` se khula hai to wahi address

URL milte hi app pehle `/api/health` check karta hai:

- **Backend mila** → **LIVE mode**: register/login, asli profiles, asli match
  aur chat — sab save hota hai. Upar "LIVE" dikhega.
- **Backend nahi mila / URL nahi diya** → **DEMO mode**: 12 sample profiles,
  kuch save nahi hota. Upar "DEMO" dikhega.

APK ke liye backend URL HTML ke andar `window.DILSE_API` mein daal kar
APK dobara banana hoga (Android project ke `build.sh` se).

## Safety / privacy notes

- **18+ only:** register aur profile dono par umar check hoti hai.
- Password kabhi saaf nahi rakha jata — `scrypt` hash save hota hai.
  Login token bhi hash karke save hota hai.
- Chat sirf **match** ke baad khulti hai; block karte hi chat band,
  profile gayab.
- Report save hoti hai — launch ke baad inhe dekhne ke liye ek admin
  page/process banana hoga (abhi reports sirf database mein jaati hain).
- User apna account khud delete kar sakta hai (`DELETE /api/me`) —
  profile, match, chat sab saath mein delete ho jata hai.
- **Photo upload hai:** browser photo ko 720×900 JPEG mein chhota karke bhejta
  hai; server type/magic bytes aur 200 KB limit check karta hai. Selfie
  verification aur OTP abhi nahi hai. Neela tick abhi demo/database se lagta hai.
- Launch se pehle privacy policy + terms ka page aur Play Store ke
  dating-app rules (18+ rating, report/block, data deletion) pure karne honge.


## Demo profiles

Discover khaali na lage isliye server 40 clearly-labelled demo profiles (20 ladkiyan + 20 ladke) seed
karta hai (`demo: true`, UI par DEMO PROFILE chip). Ye asli log nahi hain.
Asli profiles hamesha demo se pehle dikhti hain. Default mein ladka ko
ladkiyan aur ladki ko ladke dikhte/match hote hain; user ne Partner
Preferences ya filter mein khud Ladka/Ladki/Sab chuna ho to wahi chalega.
7 ladkiyon aur 7 ladkon ki featured demo profiles achhi bio/personality ke
saath pehle aati hain. Demo chat user ki baat ke hisaab se natural Hinglish
mein jawab deti hai (topic samajh kar, ek hi line repeat kiye bina) aur
DEMO/sample chat label hamesha rehta hai. Asli users badhne par demo
profiles peeche hat jayengi.
## PWA install (bina APK warning)

App installable PWA hai: `public/manifest.webmanifest`, `public/sw.js`
(service worker, API network-first) aur icons (`icon-192.png`,
`icon-512.png`, maskable, apple-touch). Link kholne par "Install app"
banner aata hai — Android Chrome mein Install, iPhone Safari mein
Share → Add to Home Screen. Isse WhatsApp par APK bhejne wali
"This file may be harmful" warning nahi aati; link share karo, log
home screen par app install kar lenge.

## Admin panel (owner ke liye)

Owner access ke liye alag admin page hai: **`/admin`**
(live: https://dilse-backend-p768.onrender.com/admin).

- Admin password se login hota hai. Password code mein saaf nahi likha —
  sirf uska hash hai; asli password owner ko alag se diya jata hai.
- **Password panel se badlo:** login karke neeche "Password badlo" hisse mein
  purana + naya password (kam se kam 8 akshar) daalo. Naya password database
  mein hash hokar save hota hai (`admin_settings` table) aur wahi sabse upar
  chalta hai. Badalne par doosri jagah ke admin login band ho jate hain,
  current wala chalta rehta hai.
- **Password bhool jao (reset):** hosting (Render) dashboard mein env var
  `ADMIN_PASSWORD` mein apna naya password set karo, phir usi se `/admin`
  par login karo — login hote hi panel se badla purana password reset (saaf)
  ho jayega aur env wala password chalega. Phir chaaho to panel se phir
  badal lo. Order ye hai: panel wala (DB) > env `ADMIN_PASSWORD` > code
  default; env login hamesha reset ka kaam karta hai.
- `ADMIN_SESSION_HOURS` se admin login kitne ghante chalega, ye badal sakte ho
  (default 24).
- Panel mein dikhta hai: total asli users, profiles, matches, messages,
  khuli reports, block users; users ki list (contact aadha chhupa hua),
  reports ki list. Owner kisi user ko block/unblock/delete kar sakta hai
  aur report ko hal/hata sakta hai. Demo profiles delete nahi hoti.
- Galat password 5 baar daalne par 15 minute ke liye admin login band
  ho jata hai.
- Dhyaan do: free hosting par database `/tmp` mein hai, restart/redeploy par
  reset ho sakta hai — tab panel se badla password bhi reset hokar env/code
  wala password phir chalega. Permanent disk wali hosting par ye nahi hoga.

## Login options (mobile / Google / Facebook / Instagram / Apple)

Pehli screen par bade DilSe logo ke neeche login buttons hain:
**Mobile number, Google, Facebook, Instagram, Apple ID, Email** — bilkul
badi dating apps jaisa style, lekin DilSe ki apni branding.

### Abhi kya chalta hai (bina kisi setup ke)

- **Mobile number + password** aur **Email + password** — register/login
  dono chalte hain. OTP abhi nahi hai, kyunki OTP ke liye SMS bhejne wali
  paid service lagegi; app mein jhootha OTP nahi dikhaya jata.
- Social buttons (Google/Facebook/Instagram/Apple) dabane par, jab tak
  neeche wala setup nahi hota, saaf message aata hai:
  *"ye login abhi setup ho raha hai, mobile se login karo"* — fake login
  kabhi nahi hota.

### Social login chalu karne ke liye (owner/Muse ko ye banana hoga)

Har provider ke developer console mein ek app banana hoga, phir uski
client ID/secret Render dashboard mein **Environment** mein daalni hogi.
Redirect/callback URL bilkul yehi rakhna (live domain ke hisaab se):

| Provider | Developer console | Env vars (Render mein daalo) | Redirect URL |
|---|---|---|---|
| Google | console.cloud.google.com → APIs & Services → Credentials → OAuth client ID (Web) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `https://dilse-backend-p768.onrender.com/auth/google/callback` |
| Facebook | developers.facebook.com → Create App → Facebook Login | `FACEBOOK_CLIENT_ID` (App ID), `FACEBOOK_CLIENT_SECRET` (App Secret) | `https://dilse-backend-p768.onrender.com/auth/facebook/callback` |
| Instagram | developers.facebook.com → Create App → Instagram API with Instagram Login | `INSTAGRAM_CLIENT_ID`, `INSTAGRAM_CLIENT_SECRET` | `https://dilse-backend-p768.onrender.com/auth/instagram/callback` |
| Apple ID | developer.apple.com → Certificates, IDs & Profiles → Services ID + Sign in with Apple key (.p8) | `APPLE_CLIENT_ID` (Services ID), `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` (.p8 file ka pura text) | `https://dilse-backend-p768.onrender.com/auth/apple/callback` |

Saath mein ye bhi set karo taaki redirect URL hamesha sahi bane:

- `PUBLIC_BASE_URL=https://dilse-backend-p768.onrender.com`

Notes:

- **Apple** ke liye paid Apple Developer account ($99/saal) chahiye hota hai.
- **Facebook/Instagram** login aam public ke liye chalu karne se pehle Meta
  ka app review lag sakta hai (email permission ke liye). Instagram se
  email nahi milta, sirf username/naam milta hai.
- **Google** sabse asaan hai: OAuth consent screen + Web client banate hi
  chalu ho jayega.
- Social login se naya account apne aap ban jata hai; pehli baar profile
  bharna hoga (umar 18+ wahi check hoti hai). Agar wahi verified email
  pehle se DilSe par hai to account usi se jud jata hai.
- Kaunsi login chalu hai, ye `GET /api/auth/providers` se pata chalta hai.
