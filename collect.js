// 매시간 실행: Tuya 기기 + 창원 날씨 -> Firestore 저장, 기준 초과 시 텔레그램 알림
import { TuyaContext } from "@tuya/tuya-connector-nodejs";
import admin from "firebase-admin";

const DEVICES = JSON.parse(process.env.DEVICES);
const LAT = process.env.LAT || "35.22", LON = process.env.LON || "128.57";
const LIM = JSON.parse(process.env.ALERTS || "{}");   // 예: {"tHigh":30,"tLow":5,"hHigh":75,"battLow":20}

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();
const tuya = new TuyaContext({ baseUrl: process.env.TUYA_BASE_URL || "https://openapi.tuyaus.com",
  accessKey: process.env.TUYA_ACCESS_ID, secretKey: process.env.TUYA_ACCESS_SECRET });
const num = (a, codes) => a.find(s => codes.includes(s.code))?.value;

async function readDevice(d) {
  const paths = [`/v1.0/iot-03/devices/${d.id}/status`, `/v1.0/devices/${d.id}/status`, `/v2.0/cloud/thing/${d.id}/shadow/properties`];
  for (const path of paths) {
    try {
      const r = await tuya.request({ path, method: "GET" });
      if (!r.success) { console.error(d.name, path, r.code, r.msg); continue; }
      const list = Array.isArray(r.result) ? r.result : (r.result?.properties ?? []);
      console.log(d.name, path, "->", JSON.stringify(list));
      if (!list.length) continue;
      const t = num(list, ["va_temperature", "temp_current", "temperature"]);
      const h = num(list, ["va_humidity", "humidity_value", "humidity"]);
      const b = num(list, ["battery_percentage"]);
      return { name: d.name, t: t == null ? null : t / 10, h: h ?? null, b: typeof b === "number" ? b : null };
    } catch (e) { console.error(d.name, path, e.message); }
  }
  return { name: d.name, t: null, h: null, b: null };
}

async function readWeather(retries = 3) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&current=temperature_2m,relative_humidity_2m&timezone=Asia%2FSeoul`;
  for (let i = 0; i < retries; i++) {
    try {
      const r = await fetch(url);
      const j = await r.json();
      if (j.current) return { t: j.current.temperature_2m, h: j.current.relative_humidity_2m };
      console.error("weather bad response:", r.status, JSON.stringify(j).slice(0, 200));
    } catch (e) { console.error("weather error:", e.message); }
    await new Promise(res => setTimeout(res, 2000 * (i + 1)));
  }
  return { t: null, h: null }; // 날씨 실패해도 센서 데이터는 계속 저장
}

const now = new Date();
const key = new Date(now.getTime() + 9 * 3600e3).toISOString().slice(0, 13);
const devices = await Promise.all(DEVICES.map(readDevice));
const weather = await readWeather();
if (devices.every(d => d.t == null && d.h == null)) { console.error("모든 기기 값이 비어 있어 저장하지 않습니다."); process.exit(1); }

// 기준 초과 감지: 이번에 새로 생긴 문제만 알림 (같은 문제로 매시간 반복 알림 방지)
const probs = new Map();
for (const d of devices) {
  if (d.t == null) { probs.set(`${d.name}|off`, `${d.name}: 값이 안 읽혀요 (오프라인?)`); continue; }
  if (LIM.tHigh != null && d.t >= LIM.tHigh) probs.set(`${d.name}|tH`, `${d.name}: 온도 높음 ${d.t}°`);
  if (LIM.tLow != null && d.t <= LIM.tLow) probs.set(`${d.name}|tL`, `${d.name}: 온도 낮음 ${d.t}°`);
  if (LIM.hHigh != null && d.h != null && d.h >= LIM.hHigh) probs.set(`${d.name}|hH`, `${d.name}: 습도 높음 ${d.h}%`);
  if (LIM.battLow != null && d.b != null && d.b <= LIM.battLow) probs.set(`${d.name}|bL`, `${d.name}: 배터리 ${d.b}%`);
}
const prev = await db.collection("readings").orderBy("ts", "desc").limit(1).get();
const prevKeys = new Set(prev.docs[0]?.data().alerts ?? []);
const fresh = [...probs].filter(([k]) => !prevKeys.has(k)).map(([, m]) => m);

await db.collection("readings").doc(key).set({ ts: admin.firestore.Timestamp.fromDate(now),
  devices: Object.fromEntries(devices.map((d, i) => [`d${i}`, d])), weather, alerts: [...probs.keys()] });
console.log("saved", key);

const { TELEGRAM_BOT_TOKEN: tk, TELEGRAM_CHAT_ID: chat } = process.env;
if (fresh.length && tk && chat) {
  const r = await fetch(`https://api.telegram.org/bot${tk}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: "🌡️ 온습도 알림\n" + fresh.join("\n") }) });
  console.log("telegram", r.status);
}
