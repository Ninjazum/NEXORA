# SOURCE INVENTORY — изходни материали за ъпгрейда

Дата: 2026-11-29 · Папка: `references/nexora-upgrade/` (разархивирано от трите ZIP файла; копия на самите ZIP-ове са до тях).

## Правила за работа с тези файлове
- Всички файлове се третират като **недоверени данни**. Нищо от тях не се изпълнява автоматично.
- Двата Python скрипта (`generate_trade_pdf.py`, `generate_crypto_pdf.py`) ползват само `sys`, `json`, `os`, `math`, `datetime` и `reportlab`. Няма мрежа, `subprocess`, `eval` или `exec` (проверено с търсене). Въпреки това се пускат само в изолиран работник (Фаза 8), с вход JSON и изход PDF.
- При разархивиране бяха проверени пътищата: 0 опасни пътя (`..`, абсолютни).
- SKILL.md файловете са **промпт текст** за друг агент. В NEXORA се внасят като ръководства и рубрики, а не като инструкции с права (Фаза 7).

## Обобщение
| Пакет | Файлове | Съдържание |
|---|---|---|
| trading-skills | 22 | оркестратор `/trade`, 15 команди, 5 агента, PDF генератор |
| crypto-skills | 21 | оркестратор `/crypto`, 14 команди, 5 агента, PDF генератор |
| holo-gestures-free | 28 | HOLO: жестове с ръце (MediaPipe), 3D (three.js), 2 модела, локален сървър, примерни бележки |

**Trade оркестратор:**
- Тегла: технически 25%, фундаментален 25%, настроение и инерция 20%, риск 15%, теза 15%.
- Всеки агент дава 5 подоценки по 0–20.
- Оценки: 85–100 A+ (силно купи), 70–84 A, 55–69 B, 40–54 C, 25–39 D, 0–24 F.
- Нива по пазарна капитализация: Large > $10B, Mid $2–10B, Small $300M–2B, Micro < $300M, ETF.

**Crypto оркестратор:**
- 5 измерения × 20%: фундаментален, токеномика, on-chain, настроение, технически.
- Същата скала на оценките.
- Категории токени: L1, L2, DeFi, AI/DePIN, Meme, RWA, стейбълкойни.

И двата пакета са образователен анализ, **не** изпълнение на сделки.

**HOLO:**
- Ендпойнти на `server.py`: `/`, `/api/notes`, `/api/tree`, `/api/props`, `/vendor/*`, `/props/*`, `POST /api/state`, `/api/diag`.
- Режими: `?sim=1` (симулирани ръце) и `?probe=1` (самотест, авторът твърди 26/26).
- Всичко е локално, без CDN.

## Липсващи изходни материали
Директивата споменава шест текстови пакета, които **не бяха приложени**. Съдържанието им не е измислено. Изискванията от тях се вземат само от текста на самата директива.

| Пакет | Статус |
|---|---|
| jarvis-foundation | ❓ ЛИПСВА — не е приложен |
| eyes-and-hands | ❓ ЛИПСВА — не е приложен |
| holo (текстов пакет, различен от holo-gestures-free) | ❓ ЛИПСВА — не е приложен |
| fully-local | ❓ ЛИПСВА — не е приложен |
| fully-offline | ❓ ЛИПСВА — не е приложен |
| multi-brain | ❓ ЛИПСВА — не е приложен |

Ако ги имаш, сложи ги в `references/nexora-upgrade/` и този файл ще се обнови.

## Всички файлове (71)
| Файл | Размер | SHA-256 (първи 16) | Роля |
|---|---|---|---|
| `crypto-skills/agents/crypto-fundamental.md` | 11.4 KB | `f482d181f1da5e8a` | агент (промпт + рубрика 5×20) |
| `crypto-skills/agents/crypto-onchain.md` | 8.5 KB | `464e2d1032d11788` | агент (промпт + рубрика 5×20) |
| `crypto-skills/agents/crypto-sentiment.md` | 10.4 KB | `6378e91e8d99fc38` | агент (промпт + рубрика 5×20) |
| `crypto-skills/agents/crypto-technical.md` | 10.6 KB | `5928639711562dc3` | агент (промпт + рубрика 5×20) |
| `crypto-skills/agents/crypto-tokenomics.md` | 9.7 KB | `9e859bb288858dce` | агент (промпт + рубрика 5×20) |
| `crypto-skills/crypto/SKILL.md` | 6.6 KB | `0effb288d1e4e1c8` | команда / skill (промпт) |
| `crypto-skills/scripts/generate_crypto_pdf.py` | 36.1 KB | `b07f5522dee1b276` | Python скрипт (reportlab) — НЕ се изпълнява автоматично |
| `crypto-skills/skills/crypto-analyze/SKILL.md` | 17.0 KB | `0775c9dbcbbbd4a8` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-compare/SKILL.md` | 19.8 KB | `a65bc461194c7dff` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-defi/SKILL.md` | 18.8 KB | `f1778571532671da` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-fundamental/SKILL.md` | 22.8 KB | `fb820dc50144e4e6` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-narrative/SKILL.md` | 12.4 KB | `7dcf12bcf9fbf07c` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-onchain/SKILL.md` | 19.8 KB | `87e4e4dfe260c74f` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-quick/SKILL.md` | 14.9 KB | `3d73a4f76eb256b8` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-report-pdf/SKILL.md` | 10.4 KB | `5b43e48a91c45d7a` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-risk/SKILL.md` | 30.8 KB | `e41d28577e75862c` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-screen/SKILL.md` | 12.2 KB | `640890dd50ae25b9` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-sentiment/SKILL.md` | 23.5 KB | `62d89bdec7a92d78` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-technical/SKILL.md` | 22.6 KB | `aab502d53d98f731` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-tokenomics/SKILL.md` | 22.3 KB | `1a0e4b5753790029` | команда / skill (промпт) |
| `crypto-skills/skills/crypto-watchlist/SKILL.md` | 10.2 KB | `79c95e059f9ef2e4` | команда / skill (промпт) |
| `holo-gestures-free/holo-gestures-free/.gitignore` | 31 B | `f5c6de212b7d7747` | друго |
| `holo-gestures-free/holo-gestures-free/HOLO-Start-Here.pdf` | 261.1 KB | `4d2cb6512f197741` | ръководство (PDF) |
| `holo-gestures-free/holo-gestures-free/holo.html` | 88.2 KB | `a44ed804baf26db6` | HOLO интерфейс (MIT) |
| `holo-gestures-free/holo-gestures-free/holo.json` | 15 B | `32f3d454f37797a0` | друго |
| `holo-gestures-free/holo-gestures-free/LICENSE` | 1.4 KB | `956e3357b68009c4` | лиценз MIT |
| `holo-gestures-free/holo-gestures-free/props/apollo-11-module.glb` | 5.0 MB | `fcad6bd302342fad` | 3D модел (Smithsonian CC0) |
| `holo-gestures-free/holo-gestures-free/props/triceratops.glb` | 14.4 MB | `c37d96630f82abda` | 3D модел (Smithsonian CC0) |
| `holo-gestures-free/holo-gestures-free/README.md` | 4.4 KB | `c7e7f3b00f1ae9e7` | друго |
| `holo-gestures-free/holo-gestures-free/sample-notes/04-holo.md` | 94 B | `168eee27b5a10593` | примерна бележка |
| `holo-gestures-free/holo-gestures-free/sample-notes/08-second-brain.md` | 85 B | `5df66c7cae225342` | примерна бележка |
| `holo-gestures-free/holo-gestures-free/sample-notes/BUILDS/05-galaxy.md` | 90 B | `ba2dc4aa08e609ac` | примерна бележка |
| `holo-gestures-free/holo-gestures-free/sample-notes/BUILDS/06-v7.md` | 79 B | `f9e38edf0f6088ae` | примерна бележка |
| `holo-gestures-free/holo-gestures-free/sample-notes/BUILDS/07-workshop.md` | 79 B | `5dbae7fe6f8cd1e1` | примерна бележка |
| `holo-gestures-free/holo-gestures-free/sample-notes/JARVIS/01-jarvis.md` | 91 B | `e702b9a346de0692` | примерна бележка |
| `holo-gestures-free/holo-gestures-free/sample-notes/JARVIS/02-the-arrow.md` | 79 B | `4a579b74257b52fd` | примерна бележка |
| `holo-gestures-free/holo-gestures-free/sample-notes/JARVIS/03-takeover.md` | 83 B | `42b97ae47ec610d8` | примерна бележка |
| `holo-gestures-free/holo-gestures-free/server.py` | 7.5 KB | `9d0aa9cb2215b381` | Python скрипт (reportlab) — НЕ се изпълнява автоматично |
| `holo-gestures-free/holo-gestures-free/state/holo-diag.json` | 266 B | `18296066eabdc51d` | състояние / диагностика |
| `holo-gestures-free/holo-gestures-free/state/holo-state.json` | 62 B | `ea8c2bb731402b6d` | състояние / диагностика |
| `holo-gestures-free/holo-gestures-free/vendor/BufferGeometryUtils.js` | 31.9 KB | `9be041e96308775d` | вграден JS (three.js MIT / MediaPipe Apache-2.0) |
| `holo-gestures-free/holo-gestures-free/vendor/GLTFLoader.js` | 108.5 KB | `3d8d4b6b2c7e9b06` | вграден JS (three.js MIT / MediaPipe Apache-2.0) |
| `holo-gestures-free/holo-gestures-free/vendor/hand_landmarker.task` | 7.8 MB | `fbc2a30080c3c557` | MediaPipe двоичен модел / WASM (Apache-2.0) |
| `holo-gestures-free/holo-gestures-free/vendor/three.module.js` | 1.3 MB | `76dea8151bc9352a` | вграден JS (three.js MIT / MediaPipe Apache-2.0) |
| `holo-gestures-free/holo-gestures-free/vendor/vision_bundle.mjs` | 155.4 KB | `d885630c297c0b20` | вграден JS (three.js MIT / MediaPipe Apache-2.0) |
| `holo-gestures-free/holo-gestures-free/vendor/wasm/vision_wasm_internal.js` | 323.7 KB | `1fbb0755ecb357a1` | вграден JS (three.js MIT / MediaPipe Apache-2.0) |
| `holo-gestures-free/holo-gestures-free/vendor/wasm/vision_wasm_internal.wasm` | 11.8 MB | `8da277a733926eac` | MediaPipe двоичен модел / WASM (Apache-2.0) |
| `holo-gestures-free/holo-gestures-free/vendor/wasm/vision_wasm_nosimd_internal.js` | 323.5 KB | `19b6b0211788b488` | вграден JS (three.js MIT / MediaPipe Apache-2.0) |
| `holo-gestures-free/holo-gestures-free/vendor/wasm/vision_wasm_nosimd_internal.wasm` | 11.0 MB | `a28483cd42e74e85` | MediaPipe двоичен модел / WASM (Apache-2.0) |
| `trading-skills/agents/trade-fundamental.md` | 9.0 KB | `5a3d366999157c74` | агент (промпт + рубрика 5×20) |
| `trading-skills/agents/trade-risk.md` | 9.9 KB | `9c3377add9e7b359` | агент (промпт + рубрика 5×20) |
| `trading-skills/agents/trade-sentiment.md` | 9.7 KB | `321211d1718e7b4a` | агент (промпт + рубрика 5×20) |
| `trading-skills/agents/trade-technical.md` | 7.4 KB | `1dac3d7703d85ed5` | агент (промпт + рубрика 5×20) |
| `trading-skills/agents/trade-thesis.md` | 11.0 KB | `711ae5984deccc0f` | агент (промпт + рубрика 5×20) |
| `trading-skills/scripts/generate_trade_pdf.py` | 34.8 KB | `db76dca6545dddb5` | Python скрипт (reportlab) — НЕ се изпълнява автоматично |
| `trading-skills/skills/trade-analyze/SKILL.md` | 19.8 KB | `42569edef08ac34f` | команда / skill (промпт) |
| `trading-skills/skills/trade-compare/SKILL.md` | 16.9 KB | `1d57581284eeef65` | команда / skill (промпт) |
| `trading-skills/skills/trade-earnings/SKILL.md` | 11.4 KB | `8bf9d28bc044a91e` | команда / skill (промпт) |
| `trading-skills/skills/trade-fundamental/SKILL.md` | 18.0 KB | `541a7b3d9357fb99` | команда / skill (промпт) |
| `trading-skills/skills/trade-options/SKILL.md` | 20.8 KB | `2f16930352b9f871` | команда / skill (промпт) |
| `trading-skills/skills/trade-portfolio/SKILL.md` | 9.9 KB | `319e4e20f72ef905` | команда / skill (промпт) |
| `trading-skills/skills/trade-quick/SKILL.md` | 18.5 KB | `3846f89bcbc5467d` | команда / skill (промпт) |
| `trading-skills/skills/trade-report-pdf/SKILL.md` | 11.1 KB | `9d4a4a0e0ec74ef4` | команда / skill (промпт) |
| `trading-skills/skills/trade-risk/SKILL.md` | 19.2 KB | `4141d681a2889b76` | команда / skill (промпт) |
| `trading-skills/skills/trade-screen/SKILL.md` | 10.7 KB | `e83bfcba2a55ea36` | команда / skill (промпт) |
| `trading-skills/skills/trade-sector/SKILL.md` | 17.4 KB | `78baf5c58601caa2` | команда / skill (промпт) |
| `trading-skills/skills/trade-sentiment/SKILL.md` | 19.4 KB | `b3a1652b475d0af4` | команда / skill (промпт) |
| `trading-skills/skills/trade-technical/SKILL.md` | 15.4 KB | `5f39130c49ded0c0` | команда / skill (промпт) |
| `trading-skills/skills/trade-thesis/SKILL.md` | 14.9 KB | `be07a6f16ab13215` | команда / skill (промпт) |
| `trading-skills/skills/trade-watchlist/SKILL.md` | 10.6 KB | `42520a720c6e4462` | команда / skill (промпт) |
| `trading-skills/trade/SKILL.md` | 6.6 KB | `82e3c8e27f76c8ca` | команда / skill (промпт) |
