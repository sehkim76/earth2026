// Bake the deployed officer at the map's native eight-frame cadence. The figure faces left.
import path from "node:path";
import sharp from "sharp";

const size = 156;
const frames = 8;
const output = path.resolve("public/markers");

function boot(x, stride, shade) {
  return `<g transform="translate(${x + stride * 5} ${-Math.max(0, stride) * 2.7}) rotate(${stride * 13} 0 73)">
    <path d="M-4 70h9l-1 12q0 4-5 4h-6q-3-1 0-4l4-2z" fill="${shade}"/>
    <path d="M-4 76l8 1" stroke="#b59767" stroke-width="1.4"/>
  </g>`;
}

function sleeve(x, swing) {
  return `<g transform="rotate(${swing} ${x} 56)">
    <path d="M${x-4} 54q4-3 8 2l-1 10-6 3-4-4z" fill="url(#red)"/>
    <path d="M${x-7} 65l7-1 1 4-5 2z" fill="#f4cc8a"/>
    <ellipse cx="${x-4}" cy="69" rx="3.8" ry="3.4" fill="#efad77"/>
  </g>`;
}

function officerFrame(index, walking, viewBox = "0 0 96 96") {
  const phase = Math.PI * 2 * index / frames;
  const step = Math.sin(phase);
  const stride = walking ? step : 0;
  const lift = walking ? -2 * Math.abs(step) : -0.65 * step;
  const blink = !walking && index === 6 ? 0.48 : 2.8;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="312" height="312">
    <defs>
      <linearGradient id="felt" x2=".7" y2="1" gradientUnits="objectBoundingBox"><stop stop-color="#52606a"/><stop offset=".52" stop-color="#303543"/><stop offset="1" stop-color="#171a28"/></linearGradient>
      <linearGradient id="indigo" x2="1" y2=".6"><stop stop-color="#557a92"/><stop offset=".5" stop-color="#304d67"/><stop offset="1" stop-color="#192d45"/></linearGradient>
      <linearGradient id="red" x2=".8" y2="1"><stop stop-color="#ff935a"/><stop offset=".5" stop-color="#d54e38"/><stop offset="1" stop-color="#943628"/></linearGradient>
      <radialGradient id="skin" cx=".34" cy=".32" r=".8"><stop stop-color="#ffdeb0"/><stop offset=".63" stop-color="#f4ba87"/><stop offset="1" stop-color="#c88563"/></radialGradient>
    </defs>
    <ellipse cx="47" cy="91" rx="${16 - Math.abs(stride)}" ry="3.3" fill="#231c29" opacity=".21"/>
    <g transform="translate(0 3)" stroke="#32282c" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round">
      ${boot(52, -stride, "#343944")}${boot(43, stride, "#49464a")}
      <g transform="translate(0 ${lift})">
        ${sleeve(36, -stride * 25)}
        <!-- Split indigo overcoat, light collar, blue sash and hanging command token. -->
        <path d="M36 53q9-5 19-1l6 7-4 7 5 11-9 3-7-4-3 4-13-3 6-14-4-5z" fill="url(#indigo)"/>
        <path d="M36 54l7 6 10-8-3-2-7 5-4-4z" fill="#f8dcaf"/>
        <path d="M43 60l-4 15m14-13 3 13" fill="none" stroke="#9ab1ad" stroke-width="1.1"/>
        <path d="M34 64q10 3 22-1l1 4q-11 4-23 0z" fill="#427d91"/>
        <path d="M47 66l-3 9 3 2 3-10" fill="#7fb2b6"/>
        <circle cx="41" cy="68.5" r="2.2" fill="#e4ad54"/>
        <!-- A sheathed hwando hangs at the hip. -->
        <g transform="rotate(${stride * 6} 55 65)">
          <path d="M52 64q9-3 20-9l2 2q-8 7-21 11z" fill="#633b37"/>
          <path d="M70 56l2 3m-18 4 2 5" stroke="#e0af5c" stroke-width="2.4"/>
        </g>
        ${sleeve(56, stride * 27)}
        <!-- The nearer cheek is broad and the far eye is closer to the silhouette. -->
        <path d="M29 32q3-10 20-10 19 0 19 17 0 13-13 16l-6 3-5-4q-13-2-15-12z" fill="#382e33"/>
        <path d="M29 35q2-10 18-10 15 1 15 13l-2 7q-5 11-18 10-15-1-15-12z" fill="url(#skin)"/>
        <ellipse cx="60" cy="42" rx="4" ry="5" fill="#ebaf7d"/>
        <path d="M29 36l7-2m6 0 9 2" fill="none" stroke-width="2.3"/>
        <g fill="#31262b" stroke="none">
          <ellipse cx="32" cy="40.3" rx="1.9" ry="${blink}"/><ellipse cx="46" cy="40.6" rx="2.65" ry="${blink}"/>
          ${blink > 1 ? '<path d="M31 39.3h.4m13.4 0h.6" stroke="#fff2de" stroke-width="1.25"/>' : ""}
        </g>
        <path d="M37 44l-1 2 2 .5m-1 3q3 1.4 6-.8" stroke="#9e614c" stroke-width="1.3" fill="none"/>
        <path d="M57 36q1 10-5 16t-13 2" fill="none" stroke="#64432e" stroke-width="1.6"/>
        <path d="M57 37q2 14-8 17" fill="none" stroke="#e6ba67" stroke-width="2.5" stroke-dasharray="1 2.5"/>
        <!-- Broad felt jeollip with coral tassel and a peacock feather. -->
        <path d="M18 33q0-4 15-9 2-14 14-15 14-1 18 14 12 1 15 5 1 5-14 7-24 3-43 1z" fill="url(#felt)"/>
        <path d="M33 23q13 2 31-2l1 5q-19 5-33 2z" fill="url(#red)"/>
        <path d="M20 33q24 4 56-4" stroke="#a39175" fill="none" stroke-width="1.3"/>
        <path d="M37 20q1-7 8-8" stroke="#737c84" fill="none" stroke-width="1.5"/>
        <g transform="rotate(${(walking ? 6 : 2) * step} 48 12)">
          <path d="M49 12q8-8 19-5l10 2-8 2 6 1q-14 5-22 0z" fill="url(#red)"/>
          <path d="M55 12q8-2 15-2" stroke="#ffc183" stroke-width="1.2"/>
          <path d="M50 12q6-10 17-11-2 10-17 11z" fill="#3f9385"/>
          <ellipse cx="61.5" cy="5.7" rx="3.1" ry="1.9" fill="#d6b168" stroke="none" transform="rotate(-28 61.5 5.7)"/>
          <circle cx="61" cy="5.8" r="1.2" fill="#254661" stroke="none"/>
        </g>
        <circle cx="48" cy="10.6" r="2.5" fill="#f4cb78"/>
      </g>
    </g>
  </svg>`;
}

for (const motion of ["idle", "walk"]) {
  const tiles = await Promise.all(Array.from({ length: frames }, async (_, index) => ({
    input: await sharp(Buffer.from(officerFrame(index, motion === "walk"))).resize(size, size).png().toBuffer(),
    left: index * size,
    top: 0,
  })));
  await sharp({ create: { width: size * frames, height: size, channels: 4, background: "#00000000" } })
    .composite(tiles).webp({ quality: 94, alphaQuality: 100 })
    .toFile(path.join(output, `joseon-officer-${motion}.webp`));
}

await sharp(Buffer.from(officerFrame(0, false, "15 1 68 68")))
  .resize(192, 192)
  .webp({ quality: 94, alphaQuality: 100 })
  .toFile(path.join(output, "joseon-officer-portrait.webp"));
