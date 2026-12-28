/**
 * Provider logos, bundled inline so nothing is fetched at runtime. They only identify the
 * provider in the UI; the marks remain trademarks of their owners.
 *
 * Claude: the Claude mark from simple-icons 16.37.0 (`icons/claude.svg`, brand colour
 * #D97757), CC0 1.0. https://github.com/simple-icons/simple-icons
 *
 * Codex, OpenCode, Cursor and Antigravity CLI: the Codex, OpenCode, Cursor and Antigravity CLI marks from
 * @lobehub/icons-static-svg 1.102.0 (`icons/codex.svg`, `icons/opencode.svg`,
 * `icons/cursor.svg`, `icons/antigravity.svg`); 1.107.0 (`icons/pi.svg`, `icons/grok.svg`,
 * `icons/kiro.svg`). https://github.com/lobehub/lobe-icons
 *
 * Model makers and services (Anthropic, OpenAI, DeepSeek, Kilo, OpenRouter, …): their monochrome
 * marks from @lobehub/icons-static-svg 1.107.0 (`icons/<name>.svg`), path data only. Reflection AI
 * and Subquadratic: models.dev (`logos/reflection.svg`, `logos/subq.svg`), MIT, scaled to 24. freecode,
 * DeepAI Code and Freepi: their own app icons, shipped as small PNGs. Capy, Freebuff and Particle:
 * simple monochrome marks drawn for this file (a capybara in profile, a buffalo head, a particle
 * in orbit), because there is no public mark to bundle.
 *
 * @license MIT
 * Copyright (c) 2023 LobeHub
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this
 * software and associated documentation files (the "Software"), to deal in the Software
 * without restriction, including without limitation the rights to use, copy, modify, merge,
 * publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons
 * to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or
 * substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
 * INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
 * PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE
 * FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */
import type { ComponentType } from "react";

type LogoProps = { className?: string };

const claudePath =
  "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z";

const codexPath =
  "M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z";

const openCodePath = "M16 6H8v12h8V6zm4 16H4V2h16v20z";

const piPath = "M1 1h16.5v11H12v5.5H6.5V23H1V1zm5.5 5.5V12H12V6.5H6.5zM17.5 12H23v11h-5.5V12z";

const grokPath =
  "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815";

const kiroPath =
  "M4.594 6.677C6.67-2.226 18.746-2.211 21.16 6.632c.353 1.297 1.725 7.582-1.673 13.747-1.545 2.797-5.841 5.49-6.99 1.883C8.6 25.477 3.315 24.1 5.789 18.609l-.318.143c-3.57 1.305-3.863-1.208-3.173-2.513.45-.84.727-1.335.937-1.897.353-.975.458-1.568.593-2.498.27-1.837.277-3.607.765-5.167zm8.37.01a.92.92 0 00-.81.428c-.217.323-.33.825-.33 1.462 0 .705.15 1.89 1.14 1.89h.008c.757 0 1.214-.705 1.214-1.89 0-.622-.127-1.125-.367-1.455a1.014 1.014 0 00-.855-.435zm4.08 0a.92.92 0 00-.81.428c-.217.323-.33.825-.33 1.462 0 .705.15 1.89 1.14 1.89h.008c.757 0 1.215-.705 1.215-1.89 0-.622-.128-1.125-.368-1.455a1.014 1.014 0 00-.855-.435z";

const cursorPath =
  "M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z";

const antigravityPath =
  "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z";

/** A capybara in profile (ear, eye, blunt snout), drawn for this file. */
const capyPath =
  "M4.5 8.2C6 7.2 8.8 6.7 11.6 6.5C12.4 6.4 12.9 6 13 5.4C13.1 4.8 13.8 4.6 14.3 5C14.8 5.4 14.9 6.1 14.4 6.5C16 6.7 17.6 7.4 18.8 8.6C19.7 9.5 20.1 10.8 19.9 12C19.7 13.1 18.9 13.8 17.7 14C16.5 14.2 15.6 14 15 14.3C14.2 15.1 13.7 16.2 13.4 17.2C10.4 17.9 7 17.6 5.2 16.4C4 15.6 3.6 14.3 3.9 12.9C4.1 11.2 4.2 9.6 4.5 8.2ZM15.95 9.2a0.85 0.85 0 1 0 1.7 0a0.85 0.85 0 1 0-1.7 0";

/** A buffalo head with horns, drawn for this file. */
const freebuffPath =
  "M3.2 7.4C3.4 8.3 3.8 9 4.6 9.2C3.7 10.8 3.8 12.4 4.4 13.9C5.4 15.6 8 16.6 12 16.6C16 16.6 18.6 15.6 19.6 13.9C20.2 12.4 20.3 10.8 19.4 9.2C20.2 9 20.6 8.3 20.8 7.4C20.4 7 19.8 6.8 19.2 6.9C17.5 4.6 15 3.6 12 3.6C9 3.6 6.5 4.6 4.8 6.9C4.2 6.8 3.6 7 3.2 7.4ZM8.6 10.2a0.8 0.8 0 1 0 1.6 0a0.8 0.8 0 1 0-1.6 0M13.8 10.2a0.8 0.8 0 1 0 1.6 0a0.8 0.8 0 1 0-1.6 0";

/** The Claude mark in its brand orange, which reads on both light and dark surfaces. */
export function ClaudeLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      data-provider-logo="claude"
      aria-hidden="true"
      focusable="false"
    >
      <path d={claudePath} fill="#D97757" />
    </svg>
  );
}

/** The Codex mark. Monochrome: it takes `currentColor`, so it follows the theme's text colour. */
export function CodexLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      data-provider-logo="codex"
      aria-hidden="true"
      focusable="false"
    >
      <path d={codexPath} fill="currentColor" fillRule="evenodd" clipRule="evenodd" />
    </svg>
  );
}

/** The OpenCode mark. Monochrome, like Codex's: it follows the theme's text colour. */
export function OpenCodeLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      data-provider-logo="opencode"
      aria-hidden="true"
      focusable="false"
    >
      <path d={openCodePath} fill="currentColor" fillRule="evenodd" clipRule="evenodd" />
    </svg>
  );
}

/** The Cursor mark. Monochrome, like Codex's: it follows the theme's text colour. */
export function CursorLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      data-provider-logo="cursor"
      aria-hidden="true"
      focusable="false"
    >
      <path d={cursorPath} fill="currentColor" fillRule="evenodd" clipRule="evenodd" />
    </svg>
  );
}

/** The Antigravity CLI mark. Monochrome, like Codex's: it follows the theme's text colour. */
export function AntigravityLogo({ className }: LogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      data-provider-logo="antigravity"
      aria-hidden="true"
      focusable="false"
    >
      <path d={antigravityPath} fill="currentColor" />
    </svg>
  );
}

/** A monochrome even-odd mark that follows the theme's text colour, like Codex's. */
function MonoMark({ provider, d, className }: LogoProps & { provider: string; d: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      data-provider-logo={provider}
      aria-hidden="true"
      focusable="false"
    >
      <path d={d} fill="currentColor" fillRule="evenodd" clipRule="evenodd" />
    </svg>
  );
}

/** The Pi (pi.dev) mark. */
export function PiLogo({ className }: LogoProps) {
  return <MonoMark provider="pi" d={piPath} className={className} />;
}

/** The Grok CLI mark. */
export function GrokLogo({ className }: LogoProps) {
  return <MonoMark provider="grok" d={grokPath} className={className} />;
}

/** The Kiro mark. */
export function KiroLogo({ className }: LogoProps) {
  return <MonoMark provider="kiro" d={kiroPath} className={className} />;
}

/** The Capy mark. Monochrome, like Codex's: it follows the theme's text colour. */
export function CapyLogo({ className }: LogoProps) {
  return <MonoMark provider="capy" d={capyPath} className={className} />;
}

/** The Freebuff mark. Monochrome, like Codex's: it follows the theme's text colour. */
export function FreebuffLogo({ className }: LogoProps) {
  return <MonoMark provider="freebuff" d={freebuffPath} className={className} />;
}

/*
 * Model makers and services, from the same pack (`icons/<name>.svg`): their monochrome marks,
 * path data only. Makers without a mark here get a letter tile.
 */
const brandPaths: Readonly<Record<string, string>> = {
  opencode: openCodePath,
  "opencode-go": openCodePath,
  kilo: "M0 0v24h24V0H0zm22.222 22.222H1.778V1.778h20.444v20.444zm-7.555-4.964h2.222v1.778h-2.794L12.89 17.83v-2.794h1.778v2.222zm4 0h-1.778v-2.222h-2.222v-1.778h2.793l1.207 1.207v2.793zm-7.556-2.591H9.333v-1.778h1.778v1.778zm-5.778-1.778h1.778v4h4v1.778H6.54L5.333 17.46V12.89zm13.334-3.556v1.778h-5.778V9.333h1.987V7.111h-1.987V5.333h2.558l1.206 1.207v2.793h2.014zm-11.556-2h2.222l1.778 1.778v2H9.333v-2H7.111v2H5.333V5.333h1.778v2zm4 0H9.333v-2h1.778v2z",
  openrouter:
    "M18.654 3.87a5.087 5.087 0 110 10.174L23.7 19.09c.64.641.187 1.737-.72 1.737H8.48a8.479 8.479 0 010-16.958h10.175zM8.479 7.26a5.087 5.087 0 100 10.176 5.087 5.087 0 000-10.175z",
  google:
    "M23 12.245c0-.905-.075-1.565-.236-2.25h-10.54v4.083h6.186c-.124 1.014-.797 2.542-2.294 3.569l-.021.136 3.332 2.53.23.022C21.779 18.417 23 15.593 23 12.245z M12.225 23c3.03 0 5.574-.978 7.433-2.665l-3.542-2.688c-.948.648-2.22 1.1-3.891 1.1a6.745 6.745 0 01-6.386-4.572l-.132.011-3.465 2.628-.045.124C4.043 20.531 7.835 23 12.225 23z M5.84 14.175A6.65 6.65 0 015.463 12c0-.758.138-1.491.361-2.175l-.006-.147-3.508-2.67-.115.054A10.831 10.831 0 001 12c0 1.772.436 3.447 1.197 4.938l3.642-2.763z M12.225 5.253c2.108 0 3.529.892 4.34 1.638l3.167-3.031C17.787 2.088 15.255 1 12.225 1 7.834 1 4.043 3.469 2.197 7.062l3.63 2.763a6.77 6.77 0 016.398-4.572z",
  vercel: "M12 0l12 20.785H0L12 0z",
  "vercel-ai-gateway": "M12 0l12 20.785H0L12 0z",
  nvidia:
    "M10.212 8.976V7.62c.127-.01.256-.017.388-.021 3.596-.117 5.957 3.184 5.957 3.184s-2.548 3.647-5.282 3.647a3.227 3.227 0 01-1.063-.175v-4.109c1.4.174 1.681.812 2.523 2.258l1.873-1.627a4.905 4.905 0 00-3.67-1.846 6.594 6.594 0 00-.729.044m0-4.476v2.025c.13-.01.259-.019.388-.024 5.002-.174 8.261 4.226 8.261 4.226s-3.743 4.69-7.643 4.69c-.338 0-.675-.031-1.007-.092v1.25c.278.038.558.057.838.057 3.629 0 6.253-1.91 8.794-4.169.421.347 2.146 1.193 2.501 1.564-2.416 2.083-8.048 3.763-11.24 3.763-.308 0-.603-.02-.894-.048V19.5H24v-15H10.21zm0 9.756v1.068c-3.356-.616-4.287-4.21-4.287-4.21a7.173 7.173 0 014.287-2.138v1.172h-.005a3.182 3.182 0 00-2.502 1.178s.615 2.276 2.507 2.931m-5.961-3.3c1.436-1.935 3.604-3.148 5.961-3.336V6.523C5.81 6.887 2 10.723 2 10.723s2.158 6.427 8.21 7.015v-1.166C5.77 16 4.25 10.958 4.25 10.958h-.002z",
  anthropic:
    "M13.827 3.52h3.603L24 20h-3.603l-6.57-16.48zm-7.258 0h3.767L16.906 20h-3.674l-1.343-3.461H5.017l-1.344 3.46H0L6.57 3.522zm4.132 9.959L8.453 7.687 6.205 13.48H10.7z",
  openai:
    "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z",
  meta: "M6.897 4c1.915 0 3.516.932 5.43 3.376l.282-.373c.19-.246.383-.484.58-.71l.313-.35C14.588 4.788 15.792 4 17.225 4c1.273 0 2.469.557 3.491 1.516l.218.213c1.73 1.765 2.917 4.71 3.053 8.026l.011.392.002.25c0 1.501-.28 2.759-.818 3.7l-.14.23-.108.153c-.301.42-.664.758-1.086 1.009l-.265.142-.087.04a3.493 3.493 0 01-.302.118 4.117 4.117 0 01-1.33.208c-.524 0-.996-.067-1.438-.215-.614-.204-1.163-.56-1.726-1.116l-.227-.235c-.753-.812-1.534-1.976-2.493-3.586l-1.43-2.41-.544-.895-1.766 3.13-.343.592C7.597 19.156 6.227 20 4.356 20c-1.21 0-2.205-.42-2.936-1.182l-.168-.184c-.484-.573-.837-1.311-1.043-2.189l-.067-.32a8.69 8.69 0 01-.136-1.288L0 14.468c.002-.745.06-1.49.174-2.23l.1-.573c.298-1.53.828-2.958 1.536-4.157l.209-.34c1.177-1.83 2.789-3.053 4.615-3.16L6.897 4zm-.033 2.615l-.201.01c-.83.083-1.606.673-2.252 1.577l-.138.199-.01.018c-.67 1.017-1.185 2.378-1.456 3.845l-.004.022a12.591 12.591 0 00-.207 2.254l.002.188c.004.18.017.36.04.54l.043.291c.092.503.257.908.486 1.208l.117.137c.303.323.698.492 1.17.492 1.1 0 1.796-.676 3.696-3.641l2.175-3.4.454-.701-.139-.198C9.11 7.3 8.084 6.616 6.864 6.616zm10.196-.552l-.176.007c-.635.048-1.223.359-1.82.933l-.196.198c-.439.462-.887 1.064-1.367 1.807l.266.398c.18.274.362.56.55.858l.293.475 1.396 2.335.695 1.114c.583.926 1.03 1.6 1.408 2.082l.213.262c.282.326.529.54.777.673l.102.05c.227.1.457.138.718.138.176.002.35-.023.518-.073.338-.104.61-.32.813-.637l.095-.163.077-.162c.194-.459.29-1.06.29-1.785l-.006-.449c-.08-2.871-.938-5.372-2.2-6.798l-.176-.189c-.67-.683-1.444-1.074-2.27-1.074z",
  deepseek:
    "M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z",
  minimax:
    "M16.278 2c1.156 0 2.093.927 2.093 2.07v12.501a.74.74 0 00.744.709.74.74 0 00.743-.709V9.099a2.06 2.06 0 012.071-2.049A2.06 2.06 0 0124 9.1v6.561a.649.649 0 01-.652.645.649.649 0 01-.653-.645V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v7.472a2.037 2.037 0 01-2.048 2.026 2.037 2.037 0 01-2.048-2.026v-12.5a.785.785 0 00-.788-.753.785.785 0 00-.789.752l-.001 15.904A2.037 2.037 0 0113.441 22a2.037 2.037 0 01-2.048-2.026V18.04c0-.356.292-.645.652-.645.36 0 .652.289.652.645v1.934c0 .263.142.506.372.638.23.131.514.131.744 0a.734.734 0 00.372-.638V4.07c0-1.143.937-2.07 2.093-2.07zm-5.674 0c1.156 0 2.093.927 2.093 2.07v11.523a.648.648 0 01-.652.645.648.648 0 01-.652-.645V4.07a.785.785 0 00-.789-.78.785.785 0 00-.789.78v14.013a2.06 2.06 0 01-2.07 2.048 2.06 2.06 0 01-2.071-2.048V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v3.8a2.06 2.06 0 01-2.071 2.049A2.06 2.06 0 010 12.9v-1.378c0-.357.292-.646.652-.646.36 0 .653.29.653.646V12.9c0 .418.343.757.766.757s.766-.339.766-.757V9.099a2.06 2.06 0 012.07-2.048 2.06 2.06 0 012.071 2.048v8.984c0 .419.343.758.767.758.423 0 .766-.339.766-.758V4.07c0-1.143.937-2.07 2.093-2.07z",
  zai: "M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z",
  qwen: "M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z",
  mistral:
    "M3.428 3.4h3.429v3.428h3.429v3.429h-.002 3.431V6.828h3.427V3.4h3.43v13.714H24v3.429H13.714v-3.428h-3.428v-3.429h-3.43v3.428h3.43v3.429H0v-3.429h3.428V3.4zm10.286 13.715h3.428v-3.429h-3.427v3.429z",
  tencent:
    "M12 0c6.627 0 12 5.373 12 12s-5.373 12-12 12S0 18.627 0 12 5.373 0 12 0zm1.652 1.123l-.01-.001c.533.097 1.023.233 1.41.404 6.084 2.683 7.396 9.214 1.601 14.338a3.781 3.781 0 01-5.337-.328 3.654 3.654 0 01-.884-3.044c-1.934.6-3.295 2.305-3.524 4.45-.204 1.912.324 4.044 2.056 5.634l.245.067C10.1 22.876 11.036 23 12 23c6.075 0 11-4.925 11-11 0-5.513-4.056-10.08-9.348-10.877zM2.748 6.21c-.178.269-.348.536-.51.803l-.235.394.078-.167A10.957 10.957 0 001 12c0 4.919 3.228 9.083 7.682 10.49l.214.065C3.523 18.528 2.84 14.149 6.47 8.68A2.234 2.234 0 102.748 6.21zm10.157-5.172c4.408 1.33 3.61 5.41 2.447 6.924-.86 1.117-2.922 1.46-3.708 2.238-.666.657-1.077 1.462-1.212 2.291A5.303 5.303 0 0112 12.258a5.672 5.672 0 001.404-11.169 10.51 10.51 0 00-.5-.052z",
  xiaomi:
    "M.958 15.936a.459.459 0 01.459.44v2.729a.46.46 0 01-.918 0v-2.729a.459.459 0 01.459-.44zm4.814-2.035a.46.46 0 01.553.45v4.754a.458.458 0 11-.918 0V15.48L3.74 17.202a.462.462 0 01-.655.016.462.462 0 01-.065-.082L.628 14.67a.459.459 0 01.658-.637l2.124 2.187 2.127-2.188a.46.46 0 01.235-.13zm2.068.004a.46.46 0 01.458.445v4.755a.46.46 0 01-.458.458.459.459 0 01-.458-.458V14.35a.459.459 0 01.458-.445zm1.973 2.014a.46.46 0 01.46.457v2.729a.46.46 0 01-.784.324.46.46 0 01-.134-.324v-2.729a.46.46 0 01.458-.458zm.002-2.045a.458.458 0 01.328.157l2.127 2.19 2.125-2.19a.459.459 0 01.784.318v4.756a.46.46 0 01-.455.458.46.46 0 01-.458-.458V15.48l-1.667 1.723a.46.46 0 01-.65.008l-.005-.005c0-.002-.002-.002-.004-.003l-2.455-2.534a.46.46 0 01-.008-.667.461.461 0 01.338-.128zm6.797 1.206a.46.46 0 01.53.651A1.966 1.966 0 0019.81 18.4a.462.462 0 01.623.18.46.46 0 01-.181.624 2.863 2.863 0 01-1.38.353l-.142-.004a2.88 2.88 0 01-2.393-4.263.461.461 0 01.274-.21zm.864-.931a2.884 2.884 0 013.915 3.914.46.46 0 01-.402.24l-.057-.004a.458.458 0 01-.164-.055.46.46 0 01-.182-.622 1.967 1.967 0 00-2.669-2.67.459.459 0 11-.441-.803zM9.59 6.368c1.481 0 1.696 1.202 1.696 1.654v2.648h-.917v-.432c-.26.346-.792.535-1.36.535-.133 0-1.289-.03-1.384-1.136-.082-.932.675-1.61 2.053-1.61h.691c0-.563-.367-.886-.983-.886-.44.013-.864.174-1.2.458l-.36-.664c.484-.379 1.012-.567 1.764-.567zm4.427.1c1.263 0 2.082.97 2.083 2.15 0 1.181-.824 2.154-2.083 2.154-1.26 0-2.084-.972-2.084-2.152 0-1.18.82-2.153 2.084-2.153zm6.801.015c.68 0 1.202.465 1.197 1.548v2.642H21.1V8.29c0-.312-.002-.98-.63-.98s-.628.667-.628.838v2.524h-.89V8.148c0-.17-.001-.838-.63-.838-.628 0-.628.668-.628.98v2.383h-.917v-4.03h.917V7a1.22 1.22 0 01.947-.516c.398 0 .76.193.982.686a1.321 1.321 0 011.195-.686zm-18.093.872l1.457-1.772H5.32L3.311 8.07l2.14 2.602H4.24L2.725 8.796 1.21 10.672H0L2.138 8.07.13 5.583h1.138l1.458 1.772zm4.149 3.317h-.916V6.644h.916v4.028zm16.99 0h-.916V6.644h.916v4.028zM9.925 8.71c-1.055 0-1.359.412-1.326.742.032.329.324.537.757.537a1.013 1.013 0 001.014-.968l.002-.31h-.447zM14.018 7.3c-.663 0-1.184.487-1.184 1.32 0 .832.52 1.32 1.184 1.32.662 0 1.182-.49 1.182-1.32 0-.832-.52-1.32-1.182-1.32zM6.417 5.001a.568.568 0 01.587.582.588.588 0 01-1.175 0A.57.57 0 016.417 5zm16.991 0a.57.57 0 01.592.582.588.588 0 01-1.174 0 .57.57 0 01.357-.542.572.572 0 01.225-.04z",
  xai: "M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z",
  moonshot:
    "M1.052 16.916l9.539 2.552a21.007 21.007 0 00.06 2.033l5.956 1.593a11.997 11.997 0 01-5.586.865l-.18-.016-.044-.004-.084-.009-.094-.01a11.605 11.605 0 01-.157-.02l-.107-.014-.11-.016a11.962 11.962 0 01-.32-.051l-.042-.008-.075-.013-.107-.02-.07-.015-.093-.019-.075-.016-.095-.02-.097-.023-.094-.022-.068-.017-.088-.022-.09-.024-.095-.025-.082-.023-.109-.03-.062-.02-.084-.025-.093-.028-.105-.034-.058-.019-.08-.026-.09-.031-.066-.024a6.293 6.293 0 01-.044-.015l-.068-.025-.101-.037-.057-.022-.08-.03-.087-.035-.088-.035-.079-.032-.095-.04-.063-.028-.063-.027a5.655 5.655 0 01-.041-.018l-.066-.03-.103-.047-.052-.024-.096-.046-.062-.03-.084-.04-.086-.044-.093-.047-.052-.027-.103-.055-.057-.03-.058-.032a6.49 6.49 0 01-.046-.026l-.094-.053-.06-.034-.051-.03-.072-.041-.082-.05-.093-.056-.052-.032-.084-.053-.061-.039-.079-.05-.07-.047-.053-.035a7.785 7.785 0 01-.054-.036l-.044-.03-.044-.03a6.066 6.066 0 01-.04-.028l-.057-.04-.076-.054-.069-.05-.074-.054-.056-.042-.076-.057-.076-.059-.086-.067-.045-.035-.064-.052-.074-.06-.089-.073-.046-.039-.046-.039a7.516 7.516 0 01-.043-.037l-.045-.04-.061-.053-.07-.062-.068-.06-.062-.058-.067-.062-.053-.05-.088-.084a13.28 13.28 0 01-.099-.097l-.029-.028-.041-.042-.069-.07-.05-.051-.05-.053a6.457 6.457 0 01-.168-.179l-.08-.088-.062-.07-.071-.08-.042-.049-.053-.062-.058-.068-.046-.056a7.175 7.175 0 01-.027-.033l-.045-.055-.066-.082-.041-.052-.05-.064-.02-.025a11.99 11.99 0 01-1.44-2.402zm-1.02-5.794l11.353 3.037a20.468 20.468 0 00-.469 2.011l10.817 2.894a12.076 12.076 0 01-1.845 2.005L.657 15.923l-.016-.046-.035-.104a11.965 11.965 0 01-.05-.153l-.007-.023a11.896 11.896 0 01-.207-.741l-.03-.126-.018-.08-.021-.097-.018-.081-.018-.09-.017-.084-.018-.094c-.026-.141-.05-.283-.071-.426l-.017-.118-.011-.083-.013-.102a12.01 12.01 0 01-.019-.161l-.005-.047a12.12 12.12 0 01-.034-2.145zm1.593-5.15l11.948 3.196c-.368.605-.705 1.231-1.01 1.875l11.295 3.022c-.142.82-.368 1.612-.668 2.365l-11.55-3.09L.124 10.26l.015-.1.008-.049.01-.067.015-.087.018-.098c.026-.148.056-.295.088-.442l.028-.124.02-.085.024-.097c.022-.09.045-.18.07-.268l.028-.102.023-.083.03-.1.025-.082.03-.096.026-.082.031-.095a11.896 11.896 0 011.01-2.232zm4.442-4.4L17.352 4.59a20.77 20.77 0 00-1.688 1.721l7.823 2.093c.267.852.442 1.744.513 2.665L2.106 5.213l.045-.065.027-.04.04-.055.046-.065.055-.076.054-.072.064-.086.05-.065.057-.073.055-.07.06-.074.055-.069.065-.077.054-.066.066-.077.053-.06.072-.082.053-.06.067-.074.054-.058.073-.078.058-.06.063-.067.168-.17.1-.098.059-.056.076-.071a12.084 12.084 0 012.272-1.677zM12.017 0h.097l.082.001.069.001.054.002.068.002.046.001.076.003.047.002.06.003.054.002.087.005.105.007.144.011.088.007.044.004.077.008.082.008.047.005.102.012.05.006.108.014.081.01.042.006.065.01.207.032.07.012.065.011.14.026.092.018.11.022.046.01.075.016.041.01L14.7.3l.042.01.065.015.049.012.071.017.096.024.112.03.113.03.113.032.05.015.07.02.078.024.073.023.05.016.05.016.076.025.099.033.102.036.048.017.064.023.093.034.11.041.116.045.1.04.047.02.06.024.041.018.063.026.04.018.057.025.11.048.1.046.074.035.075.036.06.028.092.046.091.045.102.052.053.028.049.026.046.024.06.033.041.022.052.029.088.05.106.06.087.051.057.034.053.032.096.059.088.055.098.062.036.024.064.041.084.056.04.027.062.042.062.043.023.017c.054.037.108.075.161.114l.083.06.065.048.056.043.086.065.082.064.04.03.05.041.086.069.079.065.085.071c.712.6 1.353 1.283 1.909 2.031L7.222.994l.062-.027.065-.028.081-.034.086-.035c.113-.045.227-.09.341-.131l.096-.035.093-.033.084-.03.096-.031c.087-.03.176-.058.264-.085l.091-.027.086-.025.102-.03.085-.023.1-.026L9.04.37l.09-.023.091-.022.095-.022.09-.02.098-.021.091-.02.095-.018.092-.018.1-.018.091-.016.098-.017.092-.014.097-.015.092-.013.102-.013.091-.012.105-.012.09-.01.105-.01c.093-.01.186-.018.28-.024l.106-.008.09-.005.11-.006.093-.004.1-.004.097-.002.099-.002.197-.002z",
  reflection:
    "M5.759 7.391C8.281 7.391 10.332 9.443 10.332 11.964C10.332 14.486 8.281 16.537 5.759 16.537C3.238 16.537 1.187 14.486 1.187 11.964C1.187 9.443 3.238 7.391 5.759 7.391ZM5.759 6.269C2.614 6.269 0.064 8.818 0.064 11.964C0.064 15.11 2.614 17.66 5.759 17.66C8.905 17.66 11.455 15.11 11.455 11.964C11.455 8.818 8.905 6.269 5.759 6.269ZM18.273 6.269C15.127 6.269 12.577 8.818 12.577 11.964C12.577 15.11 15.127 17.66 18.273 17.66C21.418 17.66 23.968 15.11 23.968 11.964C23.968 8.818 21.418 6.269 18.273 6.269Z",
  subquadratic: "M0 0h8v8h-8zM8 8h8v8h-8zM16 0h8v8h-8zM0 16h8v8h-8zM16 16h8v8h-8z",
  particle:
    "M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16M12 6.6a5.4 5.4 0 1 0 0 10.8a5.4 5.4 0 1 0 0-10.8M10.4 12a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0",
};

const providerLogos: Readonly<Record<string, ComponentType<LogoProps>>> = {
  claude: ClaudeLogo,
  codex: CodexLogo,
  opencode: OpenCodeLogo,
  cursor: CursorLogo,
  antigravity: AntigravityLogo,
  pi: PiLogo,
  grok: GrokLogo,
  kiro: KiroLogo,
  freecode: FreecodeLogo,
  deepai: DeepAILogo,
  freepi: FreepiLogo,
  capy: CapyLogo,
  freebuff: FreebuffLogo,
};

/**
 * The logo for a provider id, or `undefined` when there is none (including `fake`), in which
 * case callers show the monogram tile. Presentation only, like the monogram hues: nothing may
 * branch on it.
 */
export function providerLogo(provider: string): ComponentType<LogoProps> | undefined {
  return Object.hasOwn(providerLogos, provider) ? providerLogos[provider] : undefined;
}

/** One path of a provider's mark on its 24×24 grid. */
export interface MarkPath {
  d: string;
  /** Its own colour, or null to take the surrounding text colour (monochrome marks). */
  fill: string | null;
  evenOdd: boolean;
}

const providerMarks: Readonly<Record<string, readonly MarkPath[]>> = {
  claude: [{ d: claudePath, fill: "#D97757", evenOdd: false }],
  codex: [{ d: codexPath, fill: null, evenOdd: true }],
  opencode: [{ d: openCodePath, fill: null, evenOdd: true }],
  cursor: [{ d: cursorPath, fill: null, evenOdd: true }],
  antigravity: [{ d: antigravityPath, fill: null, evenOdd: false }],
  pi: [{ d: piPath, fill: null, evenOdd: true }],
  grok: [{ d: grokPath, fill: null, evenOdd: true }],
  kiro: [{ d: kiroPath, fill: null, evenOdd: true }],
  capy: [{ d: capyPath, fill: null, evenOdd: true }],
  freebuff: [{ d: freebuffPath, fill: null, evenOdd: true }],
};

/**
 * The paths of a provider's bundled mark (the same ones the logos draw), for drawing it on a
 * canvas; `undefined` when there is none and callers draw the monogram.
 */
export function providerMark(provider: string): readonly MarkPath[] | undefined {
  return Object.hasOwn(providerMarks, provider) ? providerMarks[provider] : undefined;
}

/** Monogram hues for providers without a bundled logo. */
const monogramHue: Readonly<Record<string, number>> = { fake: 300 };

/** The hue of a provider's monogram tile: its own, else one hashed from its id. */
export function providerHue(provider: string): number {
  if (Object.hasOwn(monogramHue, provider)) return monogramHue[provider] as number;
  return provider ? (provider.charCodeAt(0) * 37) % 360 : 0;
}

/** An OKLCH colour: lightness 0..1, chroma, hue in degrees. */
export interface Tone {
  l: number;
  c: number;
  h: number;
}

const providerTones: Readonly<Record<string, Tone>> = {
  claude: { l: 0.7, c: 0.11, h: 45 },
  antigravity: { l: 0.7, c: 0.1, h: 265 },
  codex: { l: 0.93, c: 0.005, h: 260 },
  cursor: { l: 0.42, c: 0.01, h: 260 },
  opencode: { l: 0.62, c: 0.02, h: 250 },
  pi: { l: 0.62, c: 0.02, h: 250 },
  grok: { l: 0.42, c: 0.01, h: 260 },
  kiro: { l: 0.6, c: 0.16, h: 300 },
  freecode: { l: 0.72, c: 0.11, h: 160 },
  deepai: { l: 0.7, c: 0.12, h: 260 },
  freepi: { l: 0.7, c: 0.1, h: 30 },
  capy: { l: 0.62, c: 0.09, h: 50 },
  freebuff: { l: 0.52, c: 0.1, h: 28 },
};

/**
 * A provider's body tone on the Factory floor (#420): its own clay colour, else a soft one at its
 * monogram hue. Presentation only, like the logos: nothing may branch on it.
 */
export function providerTone(provider: string): Tone {
  if (Object.hasOwn(providerTones, provider)) return providerTones[provider] as Tone;
  return { l: 0.72, c: 0.09, h: providerHue(provider) };
}

/** The freecode app icon (its own `freecode.ico`, 48px PNG): a picture, so it keeps its colours. */
const freecodeIcon =
  "data:image/png;base64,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";

/** The DeepAI Code app icon (from its installed executable, 32px PNG). */
const deepaiIcon =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAS0SURBVFhH7ZZ9TNVlFMef+87vcrlwRcys6RqzSORNvJeLgCCY9OLLYJMZW2u2XlhB0cxl/VMpxWq1Wc2UZLWVlcwtp0tirZWRvahESc0VtULaIN4E5ILm5fJt5/x4rpcfl8uParW2nu27393ze55zPvc855znJ2IsXvybEtqJf1r/XQCnNXuKYqzT57V7wmnOALG2VYiLyoHD7IVicLPsRg87dCk5vMY+OUdrSVobodIN4LR6EWdbBYshAwaRwoavdhXimvlFmO9YDZsxE0IsQ7TFg4WuNUiIyYfZkMbraZ/W3pwAnBY1pAaRCk/67XjlpYP4uvV79PcPYnhoBB2/dOHI4Y9R82Qdjn90GgP9Q+js7MY7BxrhTtsCIZJnPBJ9ANZsWEQGdjyyG5cu/Q4aExMT/JxpyPd+/zgqK56BVWSGhZgVgEJtFKnY9cQ+NhgIBNgoPckJKzCB8XF1np5yfmzsIn768VfU173LdhzmrGn2IwLQJrNIR372Vly+7A86m20QBI3G95phFStgNayYZlsXAGU1JVbtrno2SP8wdBAQRYIcyojIeRrj/nEUF90Hk0hHXFT4RNQBkIzdLxyYAhAIqI7DDXkE8v2J5lauDK1tXQBU70Kk4I4tj7MxNjzpgMbg4AWcOvktmho/w+lT38HnG7uyLkB5oEJtuLmSKyhcFCICUNZS4rjsOexIju6uPjxc9RyWLCzmdXajm59J121EbU09RkZGeR3lDY09Lx/kPzJnAAlhE5l4/9inbOzDD77E9UvWc24ok465vMxeRE02o6K8e9Dz20AQ+PMT36j2zGpD0wVARomYnCcvLeGwNrzdBIfNw1ntUnLhtF3p+WRYtl0hbkDpxupgHpzr6EJCzGpET7ZsXQDRJg9LESuxeME63Lt1J5x2LxSTm3NDu15q+dJSXJuwFkIk4lBDEwN0nuvGAmd+8M7QBRAfnYd4Rx47s5vcMIhkntcaUOfUJ+VL8yctGB7yoax0G0o2VTFA25kfEKfQBZY1bf8UAHpJlFfFFfC59faeR3Xls1yKdOFoN4cCOExZcEXnor29g51SyT69cz/8fj/fE9TKw+2fBkDX66J5hejrG2RDNU+9CiGS+My1m6Xo7MmBJ7OcHcsy7elRE/Gx7S9ycsrrOgKAevaUMHv3NODokeMoK93OJUSbtRms7snGPCWXHdTtPcQO1c6oQvh8o0hftplbcqxtlghIOSxemEUGjCINitnNR2I2ZPA7AqHqIDGULZsjVF726JQbUnbN1/Yf5iY004dJWACS/PKhnLgxcROK11RAsVCdJzEYiXJDMa5EVUUtxkYvskOCkM47fu5C4uJbEDXDVRwRQIo20l1esr4ab7x+FNseeh633nQ/blv3AP8++UVbMOzU+WTtXxj2YW3B3XyVRyrbWQFIsVYKcyoKcu4KtuTQcMsh51pbziI3606OUiTnugFI/G1gSIXNlIENxQ/y2X7VchZ9vYM4PzCEtjPteOvNYyjfvAMxUVmw0BU8w7mHSjcASSaSUaSwYm05WBRfyKJ/ahKpMIjlU9bOpjkBSJEzqgLqbPLTnBqRTFzt+kj6UwBSlKCh0r7Xo78E8Hfof4A/AFHMD37AF6npAAAAAElFTkSuQmCC";

/** The Freepi icon (the 32px PNG its site serves). */
const freepiIcon =
  "data:image/png;base64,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";

function RasterLogo({ src, provider, className }: LogoProps & { src: string; provider: string }) {
  return (
    <img
      src={src}
      alt=""
      className={className}
      data-provider-logo={provider}
      aria-hidden="true"
      draggable={false}
    />
  );
}

/** The freecode app icon. */
export function FreecodeLogo({ className }: LogoProps) {
  return <RasterLogo src={freecodeIcon} provider="freecode" className={className} />;
}

/** The DeepAI Code app icon. */
export function DeepAILogo({ className }: LogoProps) {
  return <RasterLogo src={deepaiIcon} provider="deepai" className={className} />;
}

/** The Freepi icon. */
export function FreepiLogo({ className }: LogoProps) {
  return <RasterLogo src={freepiIcon} provider="freepi" className={className} />;
}

/** A model maker's or service's mark, monochrome so it follows the theme's text colour. */
export function BrandLogo({ brand, className }: LogoProps & { brand: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      data-brand-logo={brand}
      aria-hidden="true"
      focusable="false"
    >
      <path d={brandPaths[brand]} fill="currentColor" fillRule="evenodd" clipRule="evenodd" />
    </svg>
  );
}

/** Whether a maker or service has a bundled mark; without one callers show a letter tile. */
export function hasBrandLogo(brand: string): boolean {
  return Object.hasOwn(brandPaths, brand);
}
