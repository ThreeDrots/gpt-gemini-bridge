// Mini-app frontend, single HTML served by worker at /public/app.
// Dark gold v19 style. Talks to /public/api with Telegram WebApp initData.
// Main showcase approved 2026-12-21: wide cover + fixed 3x3 grid,
// remaining samples in the catalog feed below. Main never rotates.
// Sample photos are served by the worker at /public/img/<name>.jpg.
export const COVER_IMG = "/public/img/cover.jpg?v=4";
export const RECIPES = [
  {
    "id": "new_year_red_velvet",
    "title": "Новый год · красный бархат",
    "category": "girls",
    "section": "main",
    "prompt": "Elegant adult woman in a red velvet evening dress sitting calmly in a cream armchair beside a decorated Christmas tree, champagne glass held low in both hands, warm window light, large clearly visible face, natural relaxed pose, photorealistic",
    "img": "/public/img/new-year-red-velvet.jpg",
    "price": 10
  },
  {
    "id": "new_year_white_bow",
    "title": "Новый год · белое платье",
    "category": "girls",
    "section": "main",
    "prompt": "Elegant adult woman in an ivory satin evening gown with a large bow at the back and long gloves beside a flocked white and gold Christmas tree near a fireplace and mirror, plain gift boxes without logos, large clearly visible face, photorealistic",
    "img": "/public/img/new-year-white-bow.jpg",
    "price": 10
  },
  {
    "id": "girl_red_dress",
    "title": "Красное вечернее платье",
    "category": "girls",
    "section": "main",
    "prompt": "Chic red evening dress on an elegant hotel staircase, large clearly visible face, natural confident pose, photorealistic",
    "img": "/public/img/girl-red-dress.jpg",
    "price": 10
  },
  {
    "id": "girl_business_selfie",
    "title": "Деловое селфи",
    "category": "girls",
    "section": "main",
    "prompt": "Business suit selfie in a modern office, leaning naturally toward the camera, correct hands, large clearly visible face, photorealistic",
    "img": "/public/img/girl-business-selfie.jpg",
    "price": 10
  },
  {
    "id": "girl_beret",
    "title": "Берет и корсет",
    "category": "girls",
    "section": "main",
    "prompt": "Black beret, black corset top with off-shoulder ribbons, wide grey trousers, white rose choker, stone railing and historic facade, face to camera, photorealistic",
    "img": "/public/img/girl-beret.jpg",
    "price": 10
  },
  {
    "id": "girl_beach",
    "title": "Пляж",
    "category": "girls",
    "section": "main",
    "prompt": "White one-piece swimsuit on a real sunny beach, sea and sand, natural relaxed pose, large clearly visible face, photorealistic",
    "img": "/public/img/girl-beach.jpg",
    "price": 10
  },
  {
    "id": "girl_pink_shirt",
    "title": "Розовая рубашка в кафе",
    "category": "girls",
    "section": "main",
    "prompt": "Pink shirt in a cozy cafe, natural smile, large clearly visible face, photorealistic",
    "img": "/public/img/girl-pink-shirt.jpg",
    "price": 10
  },
  {
    "id": "girl_tennis",
    "title": "Теннис",
    "category": "girls",
    "section": "main",
    "prompt": "Women tennis outfit with racket on a tennis court, natural athletic pose, large clearly visible face, photorealistic",
    "img": "/public/img/girl-tennis.jpg",
    "price": 10
  },
  {
    "id": "girl_grey_dress",
    "title": "Серое платье",
    "category": "girls",
    "section": "main",
    "prompt": "Light grey fitted mini dress on thin straps, small bright pink bag, city street, full length, photorealistic",
    "img": "/public/img/girl-grey-dress.jpg",
    "price": 10
  },
  {
    "id": "girl_cat_mask",
    "title": "Маска кошки",
    "category": "girls",
    "section": "main",
    "prompt": "Black cat mask with ears, black long-sleeve bodysuit, night bar with red neon and brick wall, photorealistic",
    "img": "/public/img/girl-cat-mask.jpg",
    "price": 10
  },
  {
    "id": "girl_pattern_dress",
    "title": "Платье с узором",
    "category": "girls",
    "section": "main",
    "prompt": "White midi dress with small dark geometric pattern, dark blue striped cuffs and belt, beige bag, sunglasses raised on head, city street with flowers, photorealistic",
    "img": "/public/img/girl-pattern-dress.jpg",
    "price": 10
  },
  {
    "id": "girl_winter_mountains",
    "title": "Зима в горах",
    "category": "girls",
    "section": "main",
    "prompt": "Winter selfie in snowy mountains, warm winter outfit, bright daylight, large clearly visible face, photorealistic",
    "img": "/public/img/girl-winter-mountains.jpg",
    "price": 10
  },
  {
    "id": "girl_sweater_skirt",
    "title": "Свитер и юбка",
    "category": "girls",
    "section": "main",
    "prompt": "Cream knitted sweater, dark green mini skirt, brown crossbody bag, beige ankle boots, city street, photorealistic",
    "img": "/public/img/girl-sweater-skirt.jpg",
    "price": 10
  },
  {
    "id": "girl_white_knit",
    "title": "Белый вязаный образ",
    "category": "girls",
    "section": "main",
    "prompt": "White knitted sweater dress on a light couch, head toward camera looking at camera, cozy home light, photorealistic",
    "img": "/public/img/girl-white-knit.jpg",
    "price": 10
  },
  {
    "id": "girl_sunflowers",
    "title": "Подсолнухи",
    "category": "girls",
    "section": "main",
    "prompt": "Yellow summer dress in a sunflower field, warm sunlight, large clearly visible face, photorealistic",
    "img": "/public/img/girl-sunflowers.jpg",
    "price": 10
  },
  {
    "id": "new_year_couple_tree",
    "title": "Новый год · пара у ёлки",
    "category": "pairs",
    "section": "main",
    "prompt": "the two of them sitting together on a cream sofa beside a decorated Christmas tree, woman in a red velvet evening dress, man in a dark suit and white shirt, his arm around her shoulders, champagne glasses held low, both faces large and clearly visible, calm natural pose, photorealistic",
    "img": "/public/img/new-year-couple-tree.jpg",
    "price": 12,
    "pair": true
  },
  {
    "id": "pair_morning",
    "title": "Утренняя пара",
    "category": "pairs",
    "section": "main",
    "prompt": "the two of them in a bright bedroom in the morning, man in a white t-shirt hugging the woman in pink pajamas from behind, both faces large and clearly visible, natural pose, photorealistic",
    "img": "/public/img/pair-morning.jpg",
    "price": 12,
    "pair": true
  },
  {
    "id": "pair_umbrellas",
    "title": "Пара под зонтами",
    "category": "pairs",
    "section": "main",
    "prompt": "the two of them close together under umbrellas in black and white cinematic style, both faces large and clearly visible, photorealistic",
    "img": "/public/img/pair-umbrellas.jpg",
    "price": 12,
    "pair": true
  },
  {
    "id": "pair_wedding",
    "title": "Весёлая свадьба",
    "category": "pairs",
    "section": "main",
    "prompt": "the two of them in a funny wedding scene on castle steps, groom crawling, bride laughing and pulling his leg, both faces large and clearly visible, photorealistic",
    "img": "/public/img/pair-wedding.jpg",
    "price": 12,
    "pair": true
  },
  {
    "id": "pair_wheat",
    "title": "Пшеничное поле",
    "category": "pairs",
    "section": "main",
    "prompt": "the two of them in embroidered folk costumes in a golden wheat field, man carrying the woman, both faces large and clearly visible, photorealistic",
    "img": "/public/img/pair-wheat.jpg",
    "price": 12,
    "pair": true
  },
  {
    "id": "pair_studio_glasses",
    "title": "Студия и очки",
    "category": "pairs",
    "section": "main",
    "prompt": "the two of them as a stylish couple in glasses against an olive studio background, red lipstick, both faces large and clearly visible, photorealistic",
    "img": "/public/img/pair-studio-glasses.jpg",
    "price": 12,
    "pair": true
  },
  {
    "id": "man_suspenders",
    "title": "Подтяжки в кафе",
    "category": "men",
    "section": "main",
    "prompt": "Man in shirt with suspenders in a cozy cafe, large clearly visible face, natural confident pose, photorealistic",
    "img": "/public/img/man-suspenders.jpg",
    "price": 10
  },
  {
    "id": "man_italian_suit",
    "title": "Итальянский костюм",
    "category": "men",
    "section": "main",
    "prompt": "Grey-brown check Italian suit, white shirt, burgundy pocket square, stone columns, large clearly visible face, photorealistic",
    "img": "/public/img/man-italian-suit.jpg",
    "price": 10
  },
  {
    "id": "man_olive_shirt",
    "title": "Оливковая рубашка",
    "category": "men",
    "section": "main",
    "prompt": "Olive shirt portrait, natural relaxed pose, large clearly visible face, photorealistic",
    "img": "/public/img/man-olive-shirt.jpg",
    "price": 10
  },
  {
    "id": "man_tennis",
    "title": "Теннис",
    "category": "men",
    "section": "main",
    "prompt": "Men tennis outfit with racket on a tennis court, natural athletic pose, large clearly visible face, photorealistic",
    "img": "/public/img/man-tennis.jpg",
    "price": 10
  },
  {
    "id": "man_velvet_jacket",
    "title": "Бархатный пиджак",
    "category": "men",
    "section": "main",
    "prompt": "Velvet jacket portrait, elegant evening mood, large clearly visible face, photorealistic",
    "img": "/public/img/man-velvet-jacket.jpg",
    "price": 10
  }
];

export function appHtml() {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Фото генератор &Dr</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>
:root{--bg:#0d0a14;--card:#1b1626;--gold:#e8c476;--text:#f5ead6;--muted:#a79bb8;--accent:#e8c476}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:system-ui,sans-serif;padding:calc(72px + env(safe-area-inset-top,0px)) 12px 96px}
h1{font-family:Georgia,serif;font-size:26px;margin:4px 0;color:var(--gold)}
.sub{color:var(--muted);font-size:14px;margin-bottom:12px}
.counters{background:#171221;border:1px solid #2c2c2c;border-radius:16px;padding:9px 12px;margin:8px 0;font-size:13px;line-height:1.55;text-align:center}.counters b{color:var(--gold)}#hero{position:relative;height:min(40vh,340px);min-height:250px;border-radius:20px;background-size:cover;background-position:center 26%;overflow:hidden;margin-bottom:10px}#hero:after{content:'';position:absolute;inset:auto 0 0 0;height:46%;background:linear-gradient(transparent,rgba(10,7,16,.92))}.heroTitle{position:absolute;left:16px;right:16px;bottom:12px;z-index:2}.heroTitle h1{font-size:30px;margin:0;text-shadow:0 2px 14px #000}.heroTitle .sub{margin:2px 0 0;color:#f5ead6;font-size:14px}.cta{display:flex;gap:10px}.cta button{flex:1;padding:14px 8px;font-size:15px;border-radius:16px}.prices{text-align:center;font-size:12px;margin:2px 0 4px}.popHead{display:flex;justify-content:space-between;align-items:baseline;margin:8px 2px 2px}.lookNote{margin:0 2px 6px;font-size:12px;color:var(--muted)}#lookCaption{font-size:13px;color:#f5ead6;text-align:center;text-shadow:0 2px 10px #000;margin-top:-4px}.popHead h3{margin:0;font-family:Georgia,serif;font-size:21px}.popHead a{color:var(--gold);font-size:13px;text-decoration:none}
.chip{background:#1c1c1c;border:1px solid #2c2c2c;border-radius:999px;padding:8px 14px;font-size:13px;color:var(--gold)}
.row{display:flex;gap:10px;overflow-x:auto;padding:6px 0}.grid2{display:grid;grid-template-columns:repeat(2,1fr);gap:9px}.grid2 .recipe{min-width:0;padding:0;border-radius:16px}.grid2 .recipe img{aspect-ratio:3/4}.grid2 .recipe b{left:10px;right:10px;bottom:9px;font-size:14px}.lookTabs{display:flex;gap:8px;margin:12px 0 8px}.lookTab{flex:1;padding:12px 6px;background:var(--card);color:var(--muted);border:1px solid #2c2c2c}.lookTab.on{color:#000;background:var(--gold)}
.recipe img{width:100%;aspect-ratio:3/4;object-fit:cover;display:block}.recipe b{position:absolute;left:14px;right:14px;bottom:12px;font-size:16px;line-height:1.15;overflow-wrap:break-word;hyphens:none;text-shadow:0 2px 12px #000}.recipe{min-width:170px;padding:0;overflow:hidden;position:relative;background:var(--card);border:1px solid #262626;border-radius:16px;padding:14px;cursor:pointer}
.recipe.sel{border-color:var(--gold)}
button{background:var(--accent);color:#000;border:0;border-radius:999px;padding:16px 20px;font-weight:800;font-size:16px;cursor:pointer}
button.ghost{background:var(--card);color:var(--text);border:1px solid #262626}
textarea,input{width:100%;background:#1c1c1c;color:var(--text);border:1px solid #2c2c2c;border-radius:18px;padding:14px;font-size:16px;line-height:1.45}
.card{background:var(--card);border:1px solid #262626;border-radius:24px;padding:18px;margin:14px 0}
.gallery{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.gallery figure{margin:0;position:relative}.gallery button{padding:10px 14px;font-size:14px;margin-top:8px;width:100%}.gallery img{width:100%;border-radius:14px;display:block}
.sig{position:absolute;left:0;right:0;bottom:8px;text-align:center;font-size:12px;background:rgba(20,16,12,.55);padding:4px;border-radius:8px}
.muted{color:var(--muted);font-size:13px}.err{color:#ff9c8a}
nav{z-index:40;position:fixed;left:12px;right:12px;bottom:12px;background:#14101f;display:flex;justify-content:space-around;padding:12px;border:1px solid #2c2c2c;border-radius:24px}
#lookOverlay{display:none;position:fixed;inset:0;z-index:60;background:rgba(8,6,13,.94);padding:33vh 16px 16px;flex-direction:column;align-items:center;justify-content:flex-start;gap:10px}#lookOverlay.open{display:flex}#lookImg{width:min(92vw,520px);height:36vh;border-radius:18px;object-fit:cover;object-position:center 25%;display:block;box-shadow:0 18px 50px rgba(0,0,0,.55)}#lookTitle{font-family:Georgia,serif;font-size:26px;color:var(--gold);text-align:center;text-shadow:0 2px 12px #000}#lookClose{position:absolute;top:calc(33vh - 22px);right:16px;width:44px;height:44px;border-radius:50%;font-size:20px;padding:0;background:rgba(27,22,38,.95);color:var(--text);border:1px solid #3a304d;z-index:2}#lookChoose{width:min(420px,100%)}#hero{cursor:pointer}.cardTitle{position:absolute;left:14px;right:14px;bottom:12px}.cardTitle b{position:static}.lookSub{display:block;font-size:11px;line-height:1.25;color:#fff;text-shadow:0 1px 4px #000,0 2px 10px #000;margin-top:2px}.pairCaption{color:#fff;text-shadow:0 1px 4px #000,0 2px 10px #000}
.photoSlots{display:grid;grid-template-columns:1fr;gap:10px;margin-top:10px}.photoSlots.pair{grid-template-columns:1fr 1fr}.photoSlotWrap{min-width:0}#photo2SlotWrap{display:none}.photoSlots.pair #photo2SlotWrap{display:block}.photoSlot{position:relative;display:flex;align-items:center;justify-content:center;min-height:54px;border:1px solid var(--gold);border-radius:16px;cursor:pointer;font-weight:700;overflow:hidden;background:rgba(255,255,255,.02);text-align:center}.photoSlots.pair .photoSlot{aspect-ratio:3/4}.photoSlots:not(.pair) .photoSlot.filled{aspect-ratio:4/5;max-width:220px;margin:0 auto}.slotEmpty{display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px}.photoSlots:not(.pair) .slotEmpty{flex-direction:row}.slotEmpty .slotIcon{font-size:22px}.photoSlot img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:none}.photoSlot.filled img{display:block}.photoSlot.filled .slotEmpty{display:none}.slotTitle{position:absolute;left:10px;right:10px;bottom:8px;color:#fff;font-size:13px;text-shadow:0 1px 4px #000,0 2px 10px #000;display:none}.photoSlot.filled .slotTitle{display:block}.slotClear{position:absolute;top:8px;right:8px;width:32px;height:32px;padding:0;border-radius:50%;background:rgba(10,8,16,.75);color:#fff;border:1px solid rgba(255,255,255,.5);font-size:15px;display:none;z-index:2}.photoSlot.filled .slotClear{display:block}.slotName{font-size:12px;margin-top:5px;word-break:break-word}#pairEntry{display:block;width:100%;text-align:center;padding:14px;margin-top:10px;border:1px solid var(--gold);border-radius:14px;cursor:pointer;font-weight:700;background:none;color:var(--text)}
nav{padding:8px 6px calc(8px + env(safe-area-inset-bottom,0px))}nav button{background:none;color:var(--muted);font-weight:600;padding:4px 2px;font-size:12px;flex:1;white-space:nowrap;display:flex;flex-direction:column;align-items:center;gap:2px}nav button svg{width:21px;height:21px}nav button.on{color:var(--gold)}
</style></head><body>
<div id="homehead"><div id="hero"><div class="heroTitle"><h1>Фото генератор &Dr</h1><div class="sub">🛡 Твоё лицо сохраняется</div></div></div>
<div class="cta"><button onclick="document.getElementById('photo').click()">⬆ Загрузить фото</button><button class="ghost" onclick="document.getElementById('prompt').scrollIntoView({behavior:'smooth'})">✎ Описать образ</button></div>
<div id="ageGate" class="card" style="display:none"><b style="font-size:20px">Подтверждение возраста</b><p class="muted">Генерация доступна только совершеннолетним.</p><label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;line-height:1.4"><input type="checkbox" id="ageConfirm" style="width:22px;height:22px;flex:0 0 auto;margin:0;accent-color:var(--gold)"><span>Мне есть 18 лет</span></label><p><button id="ageConfirmBtn" style="width:100%;opacity:.45" disabled>Подтвердить</button></p><div id="ageStatus" class="muted"></div></div>
<div class="counters" id="counters">Загрузка…</div>
<div class="muted prices">2 обычных фото в день бесплатно · дальше 10 ⭐ · пара из двух фото 12 ⭐</div><div id="status" class="muted"></div></div>

<section id="tab-home">
<div class="lookTabs" role="tablist"><button type="button" data-cat="girls" class="lookTab on">Девушки</button><button type="button" data-cat="pairs" class="lookTab">Пары</button><button type="button" data-cat="men" class="lookTab">Мужчины</button></div><div class="lookNote">Пример образа. Твоё лицо сохраняется · обычное фото 10 ⭐ · пара 12 ⭐</div><div class="grid2" id="mainGrid"></div><h3 id="catalogHead" style="font-family:Georgia,serif;font-size:22px">Ещё образы</h3><div class="grid2" id="catalog"></div>
<div class="card">
<label class="muted">Твоё фото (необязательно) · после генерации не храним без согласия</label>
<textarea id="prompt" rows="3" placeholder="Опиши образ или выбери рецепт выше"></textarea>
<div id="photoSlots" class="photoSlots">
<div class="photoSlotWrap"><label class="photoSlot" id="photoSlot"><input type="file" id="photo" accept="image/jpeg,image/png,image/webp" style="display:none"><span class="slotEmpty"><span class="slotIcon">⬆</span><b>Твоё фото</b></span><img id="photoPreview" alt="Твоё загруженное фото"><span class="slotTitle">✓ Твоё фото</span><button type="button" id="photoClear" class="slotClear" aria-label="Убрать твоё фото">✕</button></label><div id="photoName" class="muted slotName"></div></div>
<div class="photoSlotWrap" id="photo2SlotWrap"><label class="photoSlot" id="photo2Slot"><input type="file" id="photo2" accept="image/jpeg,image/png,image/webp" style="display:none"><span class="slotEmpty"><span class="slotIcon">⬆</span><b>Фото партнёра</b></span><img id="photo2Preview" alt="Фото партнёра"><span class="slotTitle">✓ Фото партнёра</span><button type="button" id="photo2Clear" class="slotClear" aria-label="Убрать фото партнёра">✕</button></label><div id="photo2Name" class="muted slotName"></div></div>
</div>
<button type="button" id="pairEntry" class="ghost">⬆ Фото партнёра</button>
<div class="muted" style="margin-top:6px">Пара доступна в образах вкладки «Пары» — 12 кредитов, в бесплатные не входит.</div>
<label id="pairConsentWrap" style="display:none;gap:10px;align-items:flex-start;margin:12px 0;cursor:pointer;line-height:1.4"><input type="checkbox" id="pairConsent" style="width:22px;height:22px;flex:0 0 auto;margin:0;accent-color:var(--gold)"><span>Подтверждаю: оба человека совершеннолетние, и у меня есть разрешение использовать оба фото.</span></label>
<div id="modeBadge" class="muted" style="margin:6px 0;color:var(--gold)">Режим: Свой текст</div>
<label class="muted">Какое фото создаём</label>
<select id="resource" style="width:100%;padding:12px;border-radius:14px;background:var(--card);color:var(--text)">
<option value="paid_max" data-paid-level="max" selected>Высокое качество · чёткий портрет · 2 обычных бесплатно в день · дальше 10 · пара 12</option></select>
<div id="createSummary" class="muted" style="margin:10px 0"></div><p><button id="generate" style="width:100%">Создать · 1 фото</button></p>
<div id="genStatus" class="muted"></div>
</div>
<details class="card"><summary style="color:var(--gold);font-weight:700">Как это работает</summary><p class="muted">Загрузи фото или опиши образ, выбери рецепт и нажми «Создать». Создастся чистое фото высокого качества без подписи: 2 обычных фото в день бесплатно, дальше обычное — 10 кредитов, пара из двух фото — 12 кредитов. Старый билет за друга тоже можно потратить на одно фото.</p></details>
<details class="card"><summary style="color:var(--gold);font-weight:700">Как возвращаются сообщения помощника</summary><p class="muted">Каждое бесплатное сообщение помощника возвращается через 24 часа после использования.</p></details>
</section>

<section id="tab-assistant" hidden>
<div class="card"><div style="display:flex;gap:12px;align-items:center"><img src="data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAcFBQYFBAcGBgYIBwcICxILCwoKCxYPEA0SGhYbGhkWGRgcICgiHB4mHhgZIzAkJiorLS4tGyIyNTEsNSgsLSz/2wBDAQcICAsJCxULCxUsHRkdLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCz/wAARCADwAMADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDxq9RI5didO1QsOV29cVI582XefSq4l2uzdu1EUDZLITFCznr0qgGAwe9PluHlXaemajHBqkiGxdoP3s0pGzgc0A5bFWBGpDZ69qGMhRWNPWPJ6k45NWIYCdwBG7aSBViO3VkZAQGK8cZLc9hUOVilFspsiyszGVUA7Nk/rURhk80Dv2XqTVqV4UYR7fMf0xjNWLZYoJFnu4XOfu+W+3YfXI9PSoc7LQtQvuVfLcbS4ZQehI7UjrHj5S2f9oVO+qJJI5Ul9xw3mEsR6EHgkfWrF9cWEdnDEh8662ANhcKnPPHcmp52mrobgt0zMPOOwppGW68VfhAcLEkpj8z5csRsJPrnpVa5tpbWd45UKFTgg9Qa0U03YhwaVyLntUquQAO1RA8CnZ9qsgkJAphOTQOecYFGKBjt2BilRcn0NN2ipV+7xSAXgDmmSdOKVjk0vlO65UUDGqpC5pWBkUD0pMHaMmnRh2dUUZYnAFIBjN+VVm+Zio4z0qeUFJCjcMOoqLBwWHOKtEsgA2sc9qcQCuRyabt+YkdaegJOKYkOjjwAO/er9oimX5lDBvl/OqwUHp1/lVuBCAoMmzZ82cetZzehcVqLMY4troxDoTnjjPpVB7+VZSQFUZ5JPP8AOi8uSSRncQc7j1PvVeBFlBkLAKnUkfyrNLqzRvWyL9vbxvGJQkkfPJGGB/Wn30slvAFJhlgPOVG059CPWo4fEJtWK2sQQkYymM/rmqr3pucs3zFgc9s+xos73YXVrIhzEW3qNuex6D8afuXeu3YxPHJ5NMUSkfuyQq8D3qaOPzTiRfnb7r96t6EIvQxhVRlTyuCpTsw9K6OxvdKvLaO2vpHtbgr5XnlfkIGNvPO3GDk4PBrlxK6W5DMrbTxmo2uPNTL5+XPPesJU+fU3jPlOkvdIttPv7a8ingubPfuKxsHLYIypHTkfhzXPzhftUhVQilzhR/D7Vu+Hmgv4Dp8zbkmVjETz5UgHGfY4/Wsi+jSK5ZAfmzlvTPpzRRk+ZxluhVYq3NHZkS/oKGIzTH3I3HQ04cjgcmuo5hVbJ46VY8lPsykPulc4CjtUA+VRnk9quWu1Yy5A35wBUSdi4q7KskLRNhv500yMU2g8Cprg7n9TVdsjKkYPemndaias9BQQO/NWbRlS5jduinNU1OTwKk2kLmh66AtNSO6ZnmaQkbmyTUcZyMA96dMVkmYgYHpSABOlWtiXuJIoUnHNIMqMilxluadL0x7dqAFt/wAzUlxe5iMKADccsR3Pb+dWNJit5JrhLosm2MlMDkuDwv45qtfae9vbCZsrkkZPTtkD35rGUlzWZrGLtdFPYpbDnAJ5A71JOY4o1QgBc9P/AK3eqyyMWIGctgfpW7pOjLqrtK2CFwMelKclBXlsOnBzfLHcx0s/OuVdE4HOMY/lXR6R4Lvr0eZ5JVSx3FumK7Dw54atzNE7xnylO4A9DjvXoNlBHGOQo44wO1eZXx72gevQy5fFUPLrnwE8RcSKRtG7ahx8p7/ga5XUNJngPnIpEccpjOTnBHavoG5lCBrxVH7nJPH8OOc+1cRfaHFqWgHA8m/uGaYxsuMb2yME9gMGs6WKlvIurhYtWSPJDKrOyEYIPKnoajlbJBYgbRgAAc1s+INAvNPkPnW0iR/wsQGBA7+1c8A3I5AHc8V68Gpq8WeNNOD5ZI774YQv/wAJDC1uIJ5pG2fZpSdrg8E477Rk44rM8UgJr94zqAqSPGF2hSQOFbb2zUPhqy1ON1uLEywTEErtU/Mp6/N05Gav+OzcSayJnEL28qI6Sw5xJkdTkk56jB7g1yxt9Yeu5vNNUVdHL7i3X8KUvjvimuMEkd6SNS7g16Jwkyn5h6VMSVIPTIqJVw47Crb7ptu48KMD2FRJ2KSIJGZwF7DmoXGOPWrS8ZBqCUfP0pLcbtYSPaByCT+lT7QEHuMmmRx5wa7zwz4as9a0LUZprgQzW8JaMEgKSB3z+FYVqypLmZrRpOo7I85KbHI6jPWlY5rT1PTbixvp7a5haGSIncrDof8AD3rLVGAy3eumMlJXRg1Z2EUHdmpcZB47YpuDihWZh6YNWIs2xGDuXdkevX6027tPl85XLRnIIJJxzz3pbcxpcIJd+zPOw4P4VoxXEIWSHeZFfnLpg8dup69656l1qjaDWzOaEJCk9Np/L0rsdLja1aPZwJVwx7cfyrn9WhFvfytAS8Lt1boO+PqM10lnrWmWOn28ssnzlA21eSD0I/MGuas3OK5Ve514ZRhN8ztY9Gs52EEKCPY7EKuCCMd+ntmtyJXlBL8CuA0Hx/pksywixaEYwJMV195Fda1pTvYTCNCPnYdq8OpSlCVpqx79OrGceaDuN1/xZ4c05VhuL0SsCN0UXzBiOxrCPjyy1CXdDpVzPJnAdMHA/p+Fc1NosWjXxZtIN5IGwGm4Un8a6axu9duYoo4jptnGp5ijiL8fXgCulwpxjpr8zli6rlr+CubTLFq9ni4tm2upG2VcHmvHtf8ADP8AZ/iQWQysMso8s/7J9M8V7jDasIUUuzOB8zHjP4VzXjbSYrzS4Z8YuLeRWVh1xnkVGFrunO3RmmLw6qU+Z7oi8P28en6e9lcRTthsJNgKAcegrivG6mHxHNbRcRhASgGMFhuI/M17C0T3pykarbskbhgOWYDv7CvLPGx+0+JbiZFOxI1jRv7235SfzBrbBzvWbZhj4r2MYxOOSFmYhsjHWiBQJPap3XDtuOeefeoCuOa92589YfjJLdPp2qaEjjPNMgXdFk1LAmJRgcZqZMqO5duI/tDu0cKxBuQidB7CqU1m6DLKw78ivSfCej2brGbsZEg6+/WtjXPC1tJAIzGQr/dPceleP/aMac+S2h639nucee+p5BFGUAzwRU6ahLbyFBKRE33h1FTarCbS5MTKMoSOPrWW/wA7tjgV6kbVFfoebK9N2R6f8TtX0vWruO2S0jtrwkIZB8zbR0B9yT+FcN/YkW4IZiSvBIHBNU7+9ebU5LhmO8uec559a1bK4SeJZQeRwR70qVP2UEkFSaqSuZ13orW9u0isGx2xzWU0R3dMCu4RfMR227go5FY2o6YCjTRDAXqK1VTWzIcNLowNvzkjoKnWRNmBHiTuwb+lRMMdKZu+brVtXM07GnFcJPbiC5BMIBHA+6ccH/GpdE06BZJ3ltxK8MfmR7l3K/qMeoz+tZ8blTuGMnjmtXQ742epw+bKwidwG5yBngnH0rlqwai+U6qM1zLmLP8AZt9qcglu3+zKPu26IN2fT/69eh+A0e3sZrEysQHPDehGf51FDapFJKCgEqEqTjmptG3QazvOAhGG7f56V4lWt7SNj6Olh1SfNe9zeewhlYNKgl9CeootLaFLoB/lXOcdKh1LVbSwcBi83GfkGAPqTwKzLrXNGe0MwupFlUZJhbJ/wrmjCTOh1Yx3Ovme2VfkHy9Oa5jxFCs0CxY+VnHP9KxtE8aW2paqNM3mZX4WQjaQewPrV64u1nQqXO6KQqc+natOSUJ+8jmlUjOPuu5iahqmtf8ACP3y2d41vDaxhDwCy4POP+A81l6mt5feDbCeORZ4oEdJJMABR8uAT65J61uaM0V7rOoWTqrxS25LDPXn/wDXVDxdYnRNHTSbaOXypJmnckcKPuqR7HA611UnaajbW9zhxGsOa/Sx58V/eHdnGamubMwR7gcqTwO4pl1iKQqucLj86mR5rlVVuVFe1JvRo8aKTuirESq49TVuDKnceRTZLYhQwGM0RnAODQ2pLQEnF6nqfgq/gksfJbb5kY+XPeus1m+tH0YNI22aNdwUeorxLT9Xm06ZZY2ZSF2/LxxVy+8TXuoIkTSsEUBevOK8Gpl0pVOZbM9uGNioJPdGdr85n1NyQRls81kcb29ulX9R3m5y5BOOo71RHMpxXvU1ywSPEqPmm2RDEjAE7R0+laGnW1xFeCZFYws2OB94DOSPpis9toT5cn6U5b2WK0ijQnerFhjjaTjvWzu9jKNup0lxq1vasyR/vD0IU/jWTdapcXQC5EaDoq/1qhK6F3dedxPTpT7WMvkk8e9SopalOTehExIHHFNUc5q1KijBPSoCm44XpV3JsOU8jjNTAB+QOBUCrtOMdKkVnBAHSoZSO98Oa2bvTRHM+bmDCMDn506A/UdDT9e1CG1gfMuLjbuRQcHPauNtHeG43q7A5+baccVoyxWupavBNdSNlsJvBwfY/WvJnh4xqc3Q9ilipyp+z6kthFqWt24iu7uaNiwKRopZ29ePSuvt/CkllCLeKNIJjyRw7jpgk9Bn0FZ2mxweHTJP50rrJk7gxJPtWpoXiebVb77NbRLb2+QGlfg+4+tZVJOSbhsdlOMIW53d/iaEPhTTvDtrHdxoZLmI7zIxy0jYOf59PYVz12Rb2j3ClgJCGbnIJ5OT+grpfGGrwx6e0Mc4VlUkjOM9uDXl8eozasF0uF28tnHmN3x/dqKMJTXPIyrVIxfIkdp8ObKS4F9q05JEx2RgjgKO/wCNcvreubfiK0sE3nRN5VrMg5VwPlZfft+Iq3r3jaPStIGhaK/7xRsnuE6L6qp9fevO45ZRciRWPynOff1rtoYdzlKpLrscWJrxjGNKGtt2b2q2UlnqUsDxOhR2X5xjIBxkVveF4NOTUrQ6qW+xF/3oXrisTQ9fM2qS2+tPLc6dNsVhuJaEjADr+XI7gn2rpNY0e/0ZTHsSSJzvjuIjuRx6qR/Krrc1uSWhhRtfmRX8WXVkdRktNMybFHJhZxhsHoK58xuir65qd42mlyQeK07XTGntgwK5zgg+lVFxowsDTqybMTPqSamWMPyMDnrW5Po8caENuOEyNvrWVdWctplWwuQDzThVjPYJ0pQ3KcmWkMYOV9+tSw2LMCwUkd6W2ti7bj3OTXQeH2ibUVik2iM9S3aipUcItroFOmptX6nDg4QYrVkt8aAkhAKtPjPckL/9esoHtjjmugVUb4frKTmRdQ2/h5YrqqStb1OWCvf0OdjTCkHpnIFaVu4SPpnmqEIyCxPQmtC2wUbPGMGqkTEsR2iykmRW8vOMgd/rVO4UIJCg2jPFa/20rbG2VBg/P75AI/rWXcqTHgcgcms4t3dy5JaWGQxNNjj8hVg2JRc7jz1pdNIBAbO2taaNZIAY9uD/ABHiuedRxlY6adNSjcxYRtdsE+lalmkbRDzYt69QP6iohYgS4b5OM88ZqzFbuIldHGGPTvinOSkrEwi4u5DH4jbT7m8sXAlSOQopPVfetN9cisdNtzbsql2Ik55GRw351yOu6VdWo/tIIxindlLMOrdSPw9R0rBkupjgMenSksNGdmi/rU4aM6bV9ce+nlK8FshiTwvSsk35hgMVs5RWHzyd29fpWZ9oLD5gSPTtSqGl69B2rqjSUVY5JVZSdyRXMpwoIUVKfkIyevp0piEJwv4092VSI+rN6VqZlqzjPllwcFjkV3HgnxXJoDTWl4FuNNulKyRON20n+Jc9D/hXI26hYAAKlLBa561JVYuLNqU3CSkjvV0XR7uSd7LWYlcSlfs90RC31B6EfXFeg6B8O4NTtyHnjXy1+Rozlc468HmvAJLqQ3hnkALcdR2xitTSfFGq6TMrWd5PbkHP7tyoNedVwc52fNsdtPFKCaSPT9b0D+yTLGxBOQCePz+ledalJ9rvPLj+7uwCe5Nd9pGsN48ItNRleGeTCm7SMFSf9tfX3FZes/DzUdM1d1S6sruPzM/u518wDPUoTnP0rmwrVJuNR6o6cQ/aJcqOMltJbDUntLt9nlttk2ENj6c4NJDObWQSKxHPBrT8S6bcWepXJa2lVN+3cynHT1rn5dy8Z4A6V6dN+0Sfc4J/u20ZhJK/Sr0U7LoLQqSd9yOP+Anmqs8bQ3EsLDDRsVYe4NSKyNAUVGB8zIA6fdrrlqkcsdGNRCmR1JOauWbIJMSsoVxjJzgHPtWeDkBuQR3FSGXzIdg4aiWoloXkc4kkYnJ+UH27mk3b0fuMdulFtMscmZIi5jX5V7fU+1Sx3STXCyThnB+95KgY/Cs27GiVy/FFAPLEQITYud3rjn9a7Dwz4eXVVEabS8nIJHCgfzrFsvDlzfwpJZyJKH5Ee7Lge4rQTXE8IybvMR5xnEPmfN07gdPpXkYiTqLlpPU9ailDWotB2u+HG0e8dJJd20djx0/SuWfxBYWfzbXuFBJCj5UY/Xrj6VmeIvF+r+IryWW8uWKOf9WnyqB6ADtWLPco6+QkZ2dNxbkr9O2a76GHnGCVR3Zw1q8ZS9xWRJq/ie+1e+inmkULEu1I1XCIpGNoH0/xrNkKgYB3Y5Bpsu1HQhRgHr60jL5bFTwQSOa74xUdjilJvcbjqamQgD5jjvUIIJ64FWYYlxu2kn1PFUSh+Cy4UYHr3ogj33BPRVGBUjodm9+i9umT6U62QsoJxlskgUkMtxyYwPSpCwHA5FQmMgZHah3XdsztBGdxz/QGk0ND3cnaSM44pylXAYnHqRTPMtxalFWZpW6sxAUfQYz+ZqJGZeM4FCQ2zXtr+4t3LW80sAHTY5H8qmutbvbrBnnaQjjcxyfzrID7lPtUqqXAL9B2rJ0oXu0aKpLZM6nQPEVxFeRRPeSJbEYkDNv+XuRkYUf5wadr+qaRr1yqWsQtZMY3qnDEDuc8D6AD2rl2ZmBC9erMKqxfu7jcrHdnnNYfVo83OtGauu+XlZ0vjnSG0vxneRBflmPnL9G5/nmubmz5Dbcgebj9K9U+LWm+XdadfMp3ENC3vjkfzNeXxXH2MmMIjskiyKHXcCcdD7daMLV9pRjIWIp8lVxIY3b7PsOwBQW56ntipbbdJcKFUYzk7uAB70xiTMyrhSX5wOBn0qX7O21/n+UjBycEnrn6ZFbuSMEmWUeFpX2TOqyybMdAU9/bOK2dYvINHhhhiiUOpUjdh8n1V16pz9azbXTGnby2YF4V5RSMn3HrWZrjN9sEG7d5ACE+p6n9TXOoxqTSub8zhBuxoah4u1KeFLaO5eC3XpHEdgJPJJx157msWWdnPv8AxHufeoiMsCTk0OMcAEk8Cu2NOMdEjnlNy1ZGN0rHJyopifMzH1OM+1XriD7PZZUfMe/vWepchVQe1UiLEcvNwydRUywvcD92CXUYZR1PvVckrcOMZq7Go8pWB2kcgjqDSAjiQq+1YwzE+nNWo4dhDXRZBnOwfeP+H40q3VxzieQHnJ3HJ9eajY4J7ntQMXUrn7RMoSNIk+6kadFH9T71ZgiCYP4VRhj3XZLHJFaqKAg9TRsPcQI0jqqjLHgDPWoym0kEEMvUHg0SviTA7c07ziY8yuWCDjPX6ZoAZK6PtAjVWUYJHf8AD1qNepFEa7ly3VuaekeSaa0FuPjU7TxjNS8PKsYJ4+Y+wFKg2r7Gqccp80kDI6Z9O1SykW2fCEAkZ5xTBCjRM+7515+tIn7zjBwO9OIX+En3qbDufQ/xX0nzvBtxMo3PaOs34Z2k/k1fOzlQZ8fe+TH617tp041/T5YJZWl+2wuodmJzuUj+ZFeHpCPtNzC6DezrFHknKsG54FeZgo+zg4PozuxXvSUu6IEgZpH2HJU5JParKLsuxCoEjOclm/H+hzUUR8q5nRs42849jzW1pUe64R1UAbhjPpiumrK1zCnFOw7R55NPDTHJKxHYw521zWpSmfVJpGbLSyM31zzXrfjW0tdP8HXCQoqtGiQiQdSxOWGfxIrxmZh5iMf73NZYGarc1VLyNcXB0uWnfzHbdrD3qxbR+ZdL6LycVCV24PUmrmmyRCVI2byvMJ8yZzhEA6H69f0r03ojz1qyLUc+YkAHQb2/HpUEEZXmn3TpJcTyR7hE7kxhjkhe2fwp0Y22cjnnANTsit2ZqJvBb1yakiYkbO2aRE+Udh3qURbH3AcCqJJEGBSSEquelAySRTblsIvvxSGS2KZG88ljmrwJByaZBGNgA6KAKdJxikMiZSWzmkcbnCD+Hlvr2p5cKrOeiirWnaTd3yBoIGfcep+UE/U0pSUVeTsNRcnZEMcYG3dS/LvwvNP1O2nsC0U8LI4HQ8/qKhgTcqsOR1qk01dCaadmJdzeWAOmATVWE4QDA570/UTunjUH60sKFyOOF/KgC1bkhSo79zRkK3UHihvlGPboKhU/MM0hnqvgW/JsYIQ3z27FfpzkVwviOJ9J8ZX7RoFKXImjUjKtklhkH61ueCrhodbnhY4DBZB+eDTPidbsmtrORkyRRhSPYkf4V58Vy13Hoztl71FS6o5PV1WPUBNDxFON6D0Vucfh0/CrWhXE8c5eMqTGQQGUED8O9VZP9J0xAPm+ztu+iE8j/vr/ANCrXvXsNQmE0GqpZoUUCNo3GMD2rSXw8jREUubnTJvEviC+1XTDbTGLyxJ5zbEC5JPX61wjyZkC54B79a6W9ubGHRzFGGluWYo8oGUdeox3Uj8c+1c1ckeZnbjAxnNbYeChFpKyMa83OV2y3ne6oOcd6ZcYjPlnqcZq1piItrNfykFY14U9SaouyuQWO6RmDE+ntW97uxha2rLITcgJp5bbp7gdSaTnAx3p9wv+hEnqwpMpFSJS2M1aYgKRjjGKqQMenerDEbQR0NDEiM53YqLHmXKj05qVm+X6DrUdr81wzdR0pgasZOMAY96ZIx3YPOac2QoA5xULSgFpG+6PT+VAy5pemS6tfRwj5YBIA7Hguf7o9a9Uj+x6XY+ZviZkXYoOMDH8Iry6014WoXyoGJjGELNjGep47mnNrd/dXG/z2j2H5VQ4APrXlYjDVcRLXRI9ChXpUI92zptRNv8AvJ7uTYbjLPFtG3Hvnv6YrjgdkSbV2+ZkhRztp0/mSPmR2kZuSSc5NNncFI1XAZFwR6HP/wBauuhR9krXuc9ar7R3sZ02JNQILYAAP6VZklESgKQfpWexP2s55YCrVvEZjvbAUd66jmLduWkbc5xx0pZAvReeaeuyNCwIAXqaqMxaQhBigZ1OkTNb+J7ZslVZjG2RjrXVfEe2W78O2l6MBonCnPfn/wCtVtfBGqzWNtD5Nulzby+a0pPU46Z710914Pn1vSDY3U9tZo3LMX3Y+g+orxZYqDnGaPWWHlGDgzw/TYi92LZRuWUlMjtn/wCvip7jw3qwRJJLK58vIRSIyc13OteE7bwX4l05vOivEl5AUAbWA645/OtA+J7JLhPtB2fNnrV1cVKMk6avcKGEjOLU5WseTXkV0R9lSyYFSQcxkNXRWPhXRJNBaO/eSO+mj3pcAEhGx93A4I5Ga9Fn1bQ72ykkmuo87CQVIJz2GPwFcTNbQSaZb+ZPMsluWcALjO7GQcHPaqhXlXVtY2JqUI4d3dpXMOy8NX2r6a1jYQySzRkbUk2rHGMc/OTyc54q8fh69jpxmv4Jl2J5jtHtbaR1y2TgfQVr2Upt7U7HeEO24hW7/mTV1LycI2XkkU8EN8wI7it5Tn0ehzKEOp5+8cN78ltAsLKD5Kr/AB4zkHuSR3/Cq17YXcNkpmgdFkXzEypGRnrXey6NZeURtaAuSQyRgAjPsR2rSt9Hg1Pw9c6fFcMnkZnVtuW4HQenT3q1WsiHSueV3Gg6lpsFvc3Vq8UM67kZuh/wqA5LYBGa9r0S+s/EuhPpd+kTTW/yNG47dj/9euX8X/DuDS7Jr3SWlk2fM8THdx3IPt6c1hSxycvZ1VZ/gddXANQ9pSd1+J5lMwy3apLH7uSMZJNVJ2JkbPXvV+zAManFekeUXZGyM9KpzHfKsfYfMf6Cp3kCoS3QVViy6sxOCxJpjYvRhhT+NTozRndkD6VCMEjipVyxIxihgiYyOcc4yKhcjJHc0rPhselMduA2OaSQ2ygHDTuzDjOKvRLuAywX29qzyNtzIPU8VfgwgXABpk9Sx9meVRhgqCrKrbW8WT8349aYXYxEsABUIhaZ/mO0ehqNy9j0TUfH0xlxbXcc0JH8Qdf6VmyeOb5Z1GQYn7QDn/x4Cst106REMkhQ4w2z1rPmNrE03klpQQojZj09a8yEIbcp6M5T35jek8QLqzx28kMl1cSNthz8hDHjJKnn6V1//CCLqtksyXLQzkfu3xuAPr/P864TwreLbai4WNd8ybFJTJUnrtPY12Z8S3+hwbFt3nhTkRjGffFYYlSjNRp6HThFGVOUqmtzjtY8IeKPD8zu4leHPE0I3rj37j8ayoLrUbmNz/aDF1bBUpxj3PavVR8Q7O+sCuySCQjAWRSvP4jmvJNX1Az3EpiUIjPkJGMbj/eNdeGq1Kl1ONrHLiqNOklKErpnQLHq14xZFeVM9IiAV9MAfMfwq1peoaj4dvPO1DF3bt94sOSD7/8A6/pXN6Pea3pd4lzaXW2IOGMchBRh15U8HpWxr+vRa7D/AGpBbi3M5AuIcZG4YBOfX7v1BGc4rZx6dDlUupe8WeIfKt7eTSnj+zyklCy7m29QPY5yD9KytM8Za5btcCOeAGWPYf3XY1iLLnTri0fJeORZUPoDwefyoSJ7a8COBuwDwwIIIyORVqCtYlyd7m5DrT7RdwTyZ8oZkYhTFJ0Yd92SM4OODxXo3gvxImv6ekc2PtCfK6scnP8A9evD5C1rqLSpnaDk/jXo/wAOvDN+NYbUts0Vsw+UFTlj647D61xY2lB0+Z6M9DAVqiqcq1XX/MT4h/DeK1gn1nSzsix5kkHYDuR/PFef2yokZyeQK+mZLFHs5LeYb1YYw30rwjxl4XPh7UGkiVvsUuSh67COqn+lTgMU5/upvXoPH4VQ/e01p1OWvWyVjHpub29BTrfDIR6VACXUufvSHNXLaPEfPc17HQ8fqMXnIFAJ3Yz1qR1APHeojx144pgSEDfx0phYZ206T5UBB61A+IwGIzzzSAqMc3RJ+lXrbiUEtx2FUST5u/HfNX2KcEMP8aYkXoHSU7Tx9amSMqx65rLh80PuIz3yO1XP7SfYRnIxWbXYtPuaM2I/OQxOqlg6g9feqs0UplIEbsBjcyqSAfT9a7PxZ9mC2yomDHk42YyOMc9+cVUa6vdFsRZKyxylhJINmc55B6c//WrzaVZzSkl8j0qlFQbTZn6JHFpmrQXGoQSwRFS0ZlXbuzwDz25613plhttkk8XysMqzfNj2zXn/AIyvv7T1C0Eshe6WJRMTxs44XHQev411nhzX7a70OCykfmMBTk5ywGK58TGU4xqvrudWDnGEpUvuJr+/s7+E24niZckkMwGR7V54dKlW5dto2Ix6nGR7fzr0DU7zTISY3dGbBIGNxrn/AO1rOE3MajzILgAvGVPOD1B7H6VWEm6d7J2YYyCq2d1dGNd3tva2ypb7W2/MxBAYtjHGe34Vmw71025SWQqzsGCev+eKkuL3TYr9xGkqnOFGQVX9MmtPSLvR4r6N5rlWlU/IrKcKfxrvlLkjdJnmwh7SVm0g0vwbr2rK5itJIzOPkeTgAA8E98fhXZ6N8HpxPHNq1+pVSMxxL94eme1aWmeLYYbXY0/Q5ztOTVo+Jrm8ytjZzyH++cKPzPSvLniq8tFoexDB4eOrdzf0/wAGeG9NbdDZQM4H32Texx6dTWjDqFvGwhjUKvYjjNYNpBq9wvmpOyYPOCSB+NXI8RKS5ErfQCvOlKUnqz0IwhFaGlcz5BO0kdDXM+JdHj17w9PZyAqWHUckHsR9K2xIjAAOCfSojKiHaQpB9amMnGSlHoEopxcXsfPeteHdR0KRRd27LEfuTKCUf6Gq0cyKOOgr3jxVZ2k3hXUkZEwIiUDDo3QYP1xXiNxYvYamLWbGWUFueeRkV9JhcS60LyWqPmsVhlQnaL0ZTZt7ZqKaTAIx81aDwI2QIgSP4hwf0qNrOOZejq2Ouc13KRxOLM/c8j/MSRSXD5+U8BaupZPF1cEHgHGapSW8gnIfAHY9jVJolplVmB49asrhyqucDuRUdxazCXaEyAM5HQ1JHaOQuVIx1waTEkXvNjSMIcKB6daicQMMpOuT2I5pv2UoAAOe+7/GjCghJIzg9x1pFHWzFr25ALEk85z0A/8Ar10OpRi/0/TtYEfnLbAi4BOMBecmo7PSrCLwncatcXrx328Rw2+wEOvrnOfX8qpW+qCPQ9XtX2hbhAqrnpkjNeNNNtSj0f56M9eLSTjLqvyOLmna6vJJWB2OxfJPJJPU1Y8LySf27EBIUjkLBsHr3FD2zp5e/A/dFhjv2rJtZnt7hJUyrLhv6V6TipwcYnnRk4TUmekXHkbmbzFMnAPAyRWBq1xBaW0soILEYUdyajh1MSQeZM545yxrn7+4+2XhCMSo7ntXLSou/vHbWxEeX3ShnCkkku2Cf50ze28nPNPPzMfX0oMBEig969Ox5Vzp9G8TMJBDevGoCja5X9DXb2OrTskYtJoyrckK36jOQa8ikjMVwRnkVd0zUJtOuklQ7gDymeD/AIVw1sJGesT0KGNlC0ZHvOn65rJiMS2qzK3y7k4A+vpV9Z5M/vVi3D72M8VyHhnxPdyaa5tbiJ4G+8r/AHlPp9aLvxJCJCsjksOMeYAP0rwXRlzWsfQqvHlvfc60zwquGA39sGoJdUTYyRqWIHbnH41xd14ritIj5ksEYIyozk/1rG/4TSO5kKJI65IG3OA36cVrDCTetjCpjILRs6PxBNe6paSRwmSSGGRdywqWJPUKPcYz+FedXk80+us8yuJNwBDgg8D3r2K0SDTtIW4MhYyBcxxlj1HDdea8g1W5W78VzSIxKmRsEnnAGK9XCWScUtjxsW22pMdkqx54p5bI+lQzIwckMD7CojI3XFd1kziu0TnAb2qOYK2FPAPeohJ83pT5B5sfBHtVWFe5KY0jVV+UqehoXCkgrUCMzAA/eXoaczhWBYcN19jSSC5M0ayDlivofSqs8K+WWYc55x0z6+1WA+w4bkHvUUpbcxPKHg0Af//Z" style="width:56px;height:56px;border-radius:50%;object-fit:cover" alt=""><div><h3 style="margin:0">Помощник &Dr</h3><div class="muted">Игривый фотограф · составит запрос и подберёт образ</div></div></div>
<div class="row" style="flex-wrap:wrap;overflow:visible"><button class="ghost" data-mode="prompt">Составить запрос</button><button class="ghost" data-mode="chat">Придумать вместе</button><button class="ghost" data-mode="chat">Поболтать</button></div>
<div class="muted" id="asstCounter" style="margin:6px 0"></div><textarea id="asstText" rows="2" placeholder="расскажи, какое фото хочешь"></textarea>
<p><button id="asstSend" class="ghost">Спросить помощника</button></p>
<div id="asstOut" style="color:#f5ead6;line-height:1.5;white-space:pre-wrap"></div><p><button id="asstCopy" class="ghost" style="display:none">Скопировать совет</button></p></div>
</section>

<section id="tab-gallery" hidden><h3 style="font-family:Georgia,serif;font-size:28px;margin:8px 0 2px">Моя галерея</h3><div class="muted">только твои фото, никому не показываем</div><div class="gallery" id="gallery" style="margin-top:14px"></div><h3 style="font-family:Georgia,serif;font-size:26px">Витрина примеров</h3><div class="muted">Это примеры образов, а не твои фото.</div><div class="row" id="showcase"></div></section>

<section id="tab-profile" hidden>
<h3 style="font-family:Georgia,serif;font-size:32px;margin:8px 0 2px">Профиль и баланс</h3><div class="muted">баланс без сюрпризов</div><div id="botStats" class="muted" style="margin:8px 0"></div>
<div class="card" style="display:flex;gap:14px;align-items:center"><div style="width:64px;height:64px;border-radius:50%;background:linear-gradient(135deg,#b388ff,#ff8fab);display:flex;align-items:center;justify-content:center;font-family:Georgia,serif;font-size:30px;color:#fff">Г</div><div><b style="font-size:20px">Гость &Dr</b><div class="muted">Твои фото и ресурсы — только твои.</div></div></div>
<div class="muted" style="letter-spacing:1px">БЕСПЛАТНОЕ</div>
<div class="card">
<p><b>Бесплатные фото</b> <span style="float:right;font-size:22px" id="pfFree">–</span><br><span class="muted">2 обычных фото высокого качества в день, пара не входит</span></p>
<p><b>Сообщения помощника</b> <span style="float:right;font-size:22px" id="pfAsst">–</span><br><span class="muted">образ и разговор</span></p>
<p><b>Билет за друга</b> <span style="float:right;font-size:22px" id="pfRef">–</span><br><span class="muted">одно фото высокого качества или открытие старого кадра</span></p></div>
<div class="muted" style="letter-spacing:1px">КУПЛЕНО</div>
<div class="card">
<p><b>Кредиты</b> <span style="float:right;font-size:22px" id="pfPaid">–</span><br><span class="muted">обычное фото — 10 · пара из двух фото — 12 · открытие старого кадра 512×512 — 7 · не сгорают</span></p>
<p><b>Купленные сообщения</b> <span style="float:right;font-size:22px" id="pfMsg">–</span><br><span class="muted">после бесплатных 10</span></p></div>
<div class="muted" style="letter-spacing:1px">ПОПОЛНИТЬ · КУПЛЕННОЕ НЕ СГОРАЕТ</div>
<div class="card"><b style="font-size:26px">⭐ 10</b><p class="muted">✓ 10 кредитов<br>✓ одно обычное фото высокого качества<br>✓ кредиты складываются с другими пакетами</p><p><button data-buy="stars_10" class="ghost" style="width:100%">Купить за 10 звёзд</button></p></div><div class="card"><b style="font-size:26px">⭐ 12</b><p class="muted">✓ 12 кредитов<br>✓ пара из двух фото высокого качества</p><p><button data-buy="stars_12" class="ghost" style="width:100%">Купить за 12 звёзд</button></p></div>
<div class="card" style="border:1px solid var(--gold)"><b style="font-size:26px">⭐ 100</b> <span class="chip">выгодный пакет</span><p class="muted">✓ 100 кредитов<br>✓ обычное фото — 10, пара из двух фото — 12, открытие старого кадра 512×512 — 7<br>✓ 100 сообщений помощника</p><p><button data-buy="stars_100" style="width:100%">Взять пакет за 100 звёзд</button></p></div>
<div class="card"><h3>🎁 +5 кредитов за друга</h3><p class="muted" id="refText">Друг придёт по твоей ссылке и впервые купит любой пакет за звёзды — тебе +5 кредитов. Просто за Start награды нет.</p><p><button id="refShare" style="width:100%;background:#7fe3a8;color:#123">Позвать друга</button></p></div>
<div class="muted" style="letter-spacing:1px">ФОТО И ПРИВАТНОСТЬ</div>
<div class="card"><p><b>Сроки хранения</b><br><span class="muted">все готовые фото 180 дней, затем удаляются</span></p><p><b>Исходное фото</b><br><span class="muted">после генерации не храним без твоего согласия</span></p></div>
<p class="muted"><a href="/public/terms" style="color:var(--gold)">Условия</a> · <a href="/public/privacy" style="color:var(--gold)">Приватность</a></p>
<p><button id="deleteAccount" class="ghost" style="width:100%;color:#e8a598">Удалить аккаунт и все фото</button></p>
</section>

<nav><button data-tab="home" class="on"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 11l9-8 9 8v9a2 2 0 0 1-2 2h-4v-7h-6v7H5a2 2 0 0 1-2-2z"/></svg>Главная</button><button data-tab="gallery"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="M4 18l5-5 4 4 3-3 4 4"/></svg>Галерея</button><button data-tab="assistant"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z"/></svg>Помощник</button><button data-tab="profile"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 5-6 8-6s6.5 2 8 6"/></svg>Профиль</button></nav><div id="lookOverlay" role="dialog" aria-modal="true"><button id="lookClose" aria-label="Закрыть">✕</button><img id="lookImg" alt=""><div id="lookTitle"></div><div id="lookCaption">Пример образа. Твоё лицо сохраняется</div><button id="lookChoose">Выбрать этот образ</button></div><div id="resultOverlay" style="display:none;position:fixed;inset:0;background:rgba(10,8,16,.97);z-index:50;padding:70px 16px 20px;overflow:auto"><button id="resultClose" class="ghost" style="position:absolute;top:54px;right:16px;width:44px;height:44px;border-radius:50%;font-size:20px">✕</button><h3 style="font-family:Georgia,serif;font-size:28px;margin:0 0 12px">Твоё фото готово ❤️</h3><img id="resultImg" style="width:100%;border-radius:18px;display:block"><p><button id="resultDownload" style="width:100%">Скачать в чат с ботом</button></p><p><button id="resultGallery" class="ghost" style="width:100%">Открыть галерею</button></p></div>
<script>
const tg=window.Telegram&&window.Telegram.WebApp; if(tg){tg.ready();tg.expand();}
const initData=tg?tg.initData:"";
let selectedRecipe=null, photoDataUrl=null, photoPreviewOk=false, photo2DataUrl=null, photo2PreviewOk=false, referralCode=null, manualPair=false, ageConfirmed=false;function updateAgeGate(){$("ageGate").style.display=ageConfirmed?"none":"block";updatePairState();}function updatePairState(){const pairRecipe=!!(selectedRecipe&&selectedRecipe.pair);const pair=pairRecipe;const pairMode=pairRecipe;$("photoSlots").classList.toggle("pair",pairMode);$("pairEntry").style.display="none";$("pairConsentWrap").style.display=pairMode?"flex":"none";const btn=$("generate");btn.textContent=pair?"Создать пару · 12 ⭐":"Создать · 1 фото · 10 ⭐";btn.disabled=!ageConfirmed||!photoDataUrl||(pair&&(!photo2DataUrl||!$("pairConsent").checked));btn.style.opacity=btn.disabled?"0.45":"1";if(typeof updateSummary==="function")updateSummary();}function updateMode(){$("modeBadge").textContent=selectedRecipe?("Режим: Карточка: "+selectedRecipe.title):"Режим: Свой текст";}function fmtSize(n){return n>=1048576?(n/1048576).toFixed(1)+" МБ":Math.max(1,Math.round(n/1024))+" КБ";}
const $=id=>document.getElementById(id);
async function api(path,opts={}){let r;try{r=await fetch("/public/api"+path,{...opts,headers:{"Content-Type":"application/json","X-Telegram-Init-Data":initData,...(opts.headers||{})}});}catch(e){const err=new Error("network_error");err.network=true;throw err;}const d=await r.json().catch(()=>({}));if(!r.ok){const err=new Error(d.error_code||("http_"+r.status));err.code=d.error_code||("http_"+r.status);throw err;}return d;}
function fmtCountdown(ts){if(!ts)return"";let s=Math.max(0,Math.floor((ts-Date.now())/1000));const h=String(Math.floor(s/3600)).padStart(2,"0"),m=String(Math.floor(s%3600/60)).padStart(2,"0"),x=String(s%60).padStart(2,"0");return " · следующая через "+h+":"+m+":"+x;}
let lastBalances=null;function updateSummary(){if(!lastBalances)return;const b=lastBalances;const pair=!!(photoDataUrl&&photo2DataUrl);const price=pair?12:10;const freeLeft=b.free_generations?b.free_generations.available:0;$("createSummary").textContent=window._isBoss?"Создастся чистое фото высокого качества без подписи. BOSS: кредиты и бесплатный счётчик не спишутся.":(!pair&&freeLeft>0)?("Создастся чистое фото высокого качества без подписи. Это бесплатное фото: останется "+(freeLeft-1)+" из "+b.free_generations.limit+" на сегодня."):b.photo_credits>=price?("Создастся чистое фото высокого качества без подписи. Спишется "+price+" кредитов, останется "+(b.photo_credits-price)+"."):b.referral_hd_credits>0?("Создастся чистое фото высокого качества без подписи. Кредитов не хватает ("+b.photo_credits+" из "+price+"), спишется старый билет за друга."):("Не хватает кредитов: нужно "+price+", у тебя "+b.photo_credits+". Купи пакет в профиле: 10 кредитов — 10 ⭐, 12 кредитов — 12 ⭐, 100 кредитов — 100 ⭐.");}
function renderBalances(b){if(!b)return;lastBalances=b;$("counters").innerHTML=
 "📸 Бесплатно <b>"+b.free_generations.available+" из "+b.free_generations.limit+"</b>"+fmtCountdown(b.free_generations.next_return_at)+" · ✨ Помощник <b>"+b.free_assistant_messages.available+" из "+b.free_assistant_messages.limit+"</b>"+fmtCountdown(b.free_assistant_messages.next_return_at)+"<br>"+
 "Кредиты: <b>"+b.photo_credits+"</b> · билет за друга: <b>"+b.referral_hd_credits+"</b> · обычное фото 10 · пара 12";updateSummary();
 $("asstCounter").textContent="✨ Сообщений помощника: "+b.free_assistant_messages.available+" из "+b.free_assistant_messages.limit+(b.assistant_messages?" · купленных: "+b.assistant_messages:"");$("pfFree").textContent=b.free_generations.available+" из "+b.free_generations.limit;$("pfAsst").textContent=b.free_assistant_messages.available+" из "+b.free_assistant_messages.limit;$("pfRef").textContent=b.referral_hd_credits;const refBtn=$("refShare");if(refBtn){refBtn.disabled=false;refBtn.style.background="#7fe3a8";refBtn.style.color="#123";refBtn.textContent="Позвать друга";}$("pfPaid").textContent=b.photo_credits; $("pfMsg").textContent=b.assistant_messages;}
const RECIPES=${JSON.stringify(RECIPES)};const PAIR_CAPTION="(пара из двух фото · 12 кредитов)";
 $("hero").style.backgroundImage="url(/public/img/cover.jpg?v=4)";const cardHtml=(r,i)=>'<div class="recipe" data-idx="'+i+'"><img src="'+r.img+'" alt="" loading="lazy"><div class="cardTitle"><b>'+r.title+'</b><span class="lookSub">'+(r.pair?'Пара из двух фото · 12 ⭐':'Обычное фото · 10 ⭐ · 2 в день бесплатно')+'</span></div></div>';
let activeCat="girls";function renderShowcase(){const idx=RECIPES.map((r,i)=>[r,i]).filter(([r])=>r.category===activeCat);$("mainGrid").innerHTML=idx.slice(0,4).map(([r,i])=>cardHtml(r,i)).join("");$("catalog").innerHTML=idx.slice(4).map(([r,i])=>cardHtml(r,i)).join("");document.querySelectorAll(".lookTab").forEach(b=>b.classList.toggle("on",b.dataset.cat===activeCat));document.querySelectorAll("[data-idx]").forEach(el=>el.onclick=()=>openLook(Number(el.dataset.idx)));}
document.querySelectorAll(".lookTab").forEach(b=>b.onclick=()=>{activeCat=b.dataset.cat;renderShowcase();});renderShowcase();
function selectRecipe(idx){document.querySelectorAll("[data-idx]").forEach(x=>x.classList.toggle("sel",Number(x.dataset.idx)===idx));selectedRecipe=RECIPES[idx];$("prompt").value=selectedRecipe.title;updateMode();updatePairState();if(selectedRecipe.maxOnly){$("resource").value="paid_max";updateSummary();$("genStatus").textContent="Высокое качество: обычное фото — бесплатно в дневном лимите или 10 кредитов, пара из двух фото — 12.";}}function openLook(idx){lookIdx=idx;const r=idx===null?null:RECIPES[idx];$("lookImg").src=r?r.img:"/public/img/cover.jpg?v=4";$("lookImg").alt=r?r.title:"Обложка";$("lookTitle").textContent=r?r.title:"Фото генератор &Dr";$("lookChoose").style.display=r?"":"none";$("lookCaption").style.display=r?"":"none";$("lookCaption").innerHTML=r?(r.pair?"Пара из двух фото · 12 ⭐ · оба фото и согласие обязательны":"Обычное фото · 10 ⭐ · 2 в день бесплатно")+"<br>Свайп ← → · пример образа, твоё лицо сохраняется":"";$("lookChoose").textContent=r&&selectedRecipe===r?"✓ Этот образ выбран":"Выбрать этот образ";$("lookOverlay").classList.add("open");}function closeLook(){$("lookOverlay").classList.remove("open");lookIdx=null;}$("lookClose").onclick=closeLook;$("lookOverlay").onclick=e=>{if(e.target===$("lookOverlay"))closeLook();};$("lookChoose").onclick=()=>{if(lookIdx!==null)selectRecipe(lookIdx);closeLook();document.getElementById("photoSlots").scrollIntoView({behavior:"smooth"});};
let touchX=null;$("lookOverlay").addEventListener("touchstart",e=>{touchX=e.touches[0].clientX;},{passive:true});$("lookOverlay").addEventListener("touchend",e=>{if(touchX===null||lookIdx===null)return;const dx=e.changedTouches[0].clientX-touchX;touchX=null;if(Math.abs(dx)<40)return;const cat=RECIPES[lookIdx].category;const list=RECIPES.map((r,i)=>i).filter(i=>RECIPES[i].category===cat);let pos=list.indexOf(lookIdx);pos=(pos+(dx<0?1:-1)+list.length)%list.length;openLook(list[pos]);},{passive:true});document.addEventListener("keydown",e=>{if(e.key==="Escape")closeLook();});$("hero").onclick=()=>openLook(null);
$("prompt").oninput=()=>{if(selectedRecipe&&$("prompt").value!==selectedRecipe.title){selectedRecipe=null;document.querySelectorAll(".recipe").forEach(x=>x.classList.remove("sel"));updateMode();updatePairState();}};
$("resource").onchange=updateSummary;
function bindPhoto(ids,setData,setOk,label){const input=$(ids.input),name=$(ids.name),wrap=$(ids.wrap),pv=$(ids.preview);
$(ids.clear).onclick=e=>{e.preventDefault();e.stopPropagation();setData(null);setOk(false);input.value="";pv.removeAttribute("src");wrap.classList.remove("filled");name.textContent=label+" убрано";updatePairState();};
input.onchange=e=>{const f=e.target.files[0];e.target.value="";if(!f)return;if(!["image/jpeg","image/png","image/webp"].includes(f.type)){name.textContent="⚠ Формат не подходит ("+(f.type||"неизвестный")+"). Нужно фото JPG, PNG или WebP — выбери другое.";e.target.value="";return;}setOk(false);name.textContent="Загружаю фото: "+f.name+" · "+fmtSize(f.size)+"…";const rd=new FileReader();rd.onload=()=>{shrinkPhoto(rd.result,small=>{setData(small);const sentKb=Math.max(1,Math.round(small.length*3/4/1024));name.textContent="✓ Фото загружено: "+f.name+" · "+fmtSize(f.size)+" · отправлю "+sentKb+" КБ";pv.onerror=()=>{name.textContent="⚠ Фото не открылось, выбери другое (JPG, PNG или WebP).";setData(null);setOk(false);wrap.classList.remove("filled");};pv.onload=()=>{setOk(true);wrap.classList.add("filled");if(!$("photoSlots").classList.contains("pair"))wrap.scrollIntoView({behavior:"smooth",block:"center"});};pv.src=small;});};rd.readAsDataURL(f);};}
bindPhoto({input:"photo",name:"photoName",wrap:"photoSlot",preview:"photoPreview",clear:"photoClear"},v=>{photoDataUrl=v;updatePairState();},v=>photoPreviewOk=v,"Фото");
bindPhoto({input:"photo2",name:"photo2Name",wrap:"photo2Slot",preview:"photo2Preview",clear:"photo2Clear"},v=>{photo2DataUrl=v;updatePairState();if(v){$("resource").value="paid_max";updateSummary();$("genStatus").textContent="Пара доступна в образах вкладки «Пары» — 12 кредитов, в бесплатные не входит.";}},v=>photo2PreviewOk=v,"Фото партнёра");$("pairEntry").onclick=()=>{manualPair=true;updatePairState();$("genStatus").textContent="Заполни два окошка: твоё фото и фото партнёра.";$("photoSlots").scrollIntoView({behavior:"smooth",block:"center"});};$("pairConsent").onchange=updatePairState;updatePairState();
function shrinkPhoto(dataUrl,cb){const im=new Image();im.onerror=()=>cb(dataUrl);im.onload=()=>{try{const scale=Math.min(1,1024/Math.max(im.naturalWidth,im.naturalHeight));if(scale>=1&&dataUrl.length<400000){cb(dataUrl);return;}const c=document.createElement("canvas");c.width=Math.max(1,Math.round(im.naturalWidth*scale));c.height=Math.max(1,Math.round(im.naturalHeight*scale));const x=c.getContext("2d");x.fillStyle="#fff";x.fillRect(0,0,c.width,c.height);x.drawImage(im,0,0,c.width,c.height);cb(c.toDataURL("image/jpeg",0.85));}catch(e){cb(dataUrl);}};im.src=dataUrl;}
async function refresh(){try{const s=await api("/session",{method:"POST",body:JSON.stringify({initData})});referralCode=s.user.referral_code;ageConfirmed=!!s.user.age_confirmed;window._isBoss=!!s.is_boss;updateAgeGate();renderBalances(s.balances);if(s.is_boss)$("counters").innerHTML+=' · <b>BOSS · безлимит</b>';if(s.is_boss)api("/stats").then(st=>{$("botStats").textContent="В боте людей: "+st.users+" · готово фото: "+st.generations_ready+" · оплат: "+st.payments;}).catch(()=>{});await loadGallery();}catch(e){$("status").innerHTML='<span class=err>'+(e.code==="bot_closed"?"Бот временно закрыт: идёт обновление интерфейса. Загляни позже ❤️":"Открой приложение внутри Telegram-бота.")+'</span>';}}
async function loadGallery(){try{const g=await api("/gallery");$("gallery").innerHTML=g.assets.map(a=>'<figure><img data-photo="'+a.id+'" alt=""><figcaption class="muted">'+(a.kind==="signed_preview"?"С подписью &Dr":(a.kind==="hd_unlocked"?"Чистое без подписи 512×512":"Чистое HD"))+'</figcaption>'+(a.kind==="signed_preview"?'<button data-hd="'+a.id+'">Убрать подпись · чистое 512×512 · 7 кредитов или билет за друга</button>':"")+'<button class="ghost" data-download="'+a.id+'">Скачать</button><button class="ghost" data-del="'+a.id+'">Удалить</button></figure>').join("")||'<p class="muted">Здесь появятся твои фото</p>';
document.querySelectorAll("[data-photo]").forEach(async img=>{try{const r=await fetch("/public/api/photo/"+img.dataset.photo,{headers:{"X-Telegram-Init-Data":initData}});if(r.ok)img.src=URL.createObjectURL(await r.blob());}catch(e){}});
document.querySelectorAll("[data-hd]").forEach(b=>b.onclick=async()=>{try{await api("/assets/"+b.dataset.hd+"/hd-unlock",{method:"POST",body:"{}"});refresh();}catch(e){alert("Чтобы убрать подпись с кадра 512×512, нужен билет за друга или 7 кредитов. Открываю профиль.");document.querySelector("[data-tab=profile]").click();}});
document.querySelectorAll("[data-download]").forEach(b=>b.onclick=async()=>{b.textContent="Отправляю в чат…";try{await api("/assets/"+b.dataset.download+"/send",{method:"POST",body:"{}"});b.textContent="✓ Фото в чате с ботом";}catch(e){b.textContent="Скачать";alert("Не получилось отправить, попробуй ещё раз");}});document.querySelectorAll("[data-del]").forEach(b=>b.onclick=async()=>{if(confirm("Удалить это фото?")){await api("/assets/"+b.dataset.del,{method:"DELETE"});refresh();}});}catch(e){}}
$("generate").onclick=async()=>{if(!ageConfirmed){updateAgeGate();$("ageGate").scrollIntoView({behavior:"smooth",block:"center"});$("genStatus").textContent="Подтверди, что тебе есть 18 лет. Генерация не запущена, ресурс не списан.";return;}if(photoDataUrl&&!photoPreviewOk){$("genStatus").textContent="Фото выбрано, но превью не открылось — генерация не запущена. Выбери фото ещё раз.";return;}if(photo2DataUrl&&!photo2PreviewOk){$("genStatus").textContent="Второе фото выбрано, но превью не открылось — генерация не запущена. Выбери второе фото ещё раз.";return;}if(photoDataUrl&&photo2DataUrl&&!$("pairConsent").checked){$("genStatus").textContent="Поставь галочку подтверждения: оба совершеннолетние и есть разрешение использовать оба фото.";return;}const prompt=selectedRecipe?selectedRecipe.prompt:($("prompt").value.trim()||"");if(!prompt){$("genStatus").textContent="Выбери образ или опиши, какое фото хочешь.";return;}
$("generate").disabled=true;$("genStatus").textContent="Создаю твоё фото…";
try{const idemKey=crypto.randomUUID();const pairNow=!!(photoDataUrl&&photo2DataUrl);const useFree=!window._isBoss&&!pairNow&&lastBalances&&lastBalances.free_generations&&lastBalances.free_generations.available>0;const createBody=JSON.stringify({prompt,recipeId:selectedRecipe?selectedRecipe.id:null,resource:useFree?"free_rolling":"paid",paidLevel:"max",imageDataUrl:photoDataUrl,hasPhoto:!!photoDataUrl,secondImageDataUrl:photo2DataUrl,hasSecondPhoto:!!photo2DataUrl,pairConsent:$("pairConsent").checked});let created;try{created=await api("/generations",{method:"POST",headers:{"Idempotency-Key":idemKey},body:createBody});}catch(e){if(!e.network)throw e;$("genStatus").textContent="Связь оборвалась, проверяю, дошёл ли запрос…";await new Promise(r=>setTimeout(r,1500));created=await api("/generations",{method:"POST",headers:{"Idempotency-Key":idemKey},body:createBody});}
let job=created.job;const phrases=["Создаю твоё фото…","Подбираю освещение и детали…","Почти готово, осталось немного…"];let i=0;
let pollFails=0,polls=0;while(job.status==="queued"||job.status==="running"){$("genStatus").textContent=phrases[Math.min(i++,phrases.length-1)];await new Promise(r=>setTimeout(r,3000));if(++polls>40){job={status:"unknown"};break;}try{const polled=await api("/generations/"+job.id);pollFails=0;job=polled.job;if(polled.assets)window._lastAssets=polled.assets;if(polled.balances)renderBalances(polled.balances);}catch(e){if(e.network&&++pollFails<=5)continue;throw e;}}
if(job.status==="ready"){$("genStatus").textContent="Готово! Фото в галерее.";await refresh();const ra=(window._lastAssets||[])[0];if(ra){try{const rr=await fetch("/public/api/photo/"+ra.id,{headers:{"X-Telegram-Init-Data":initData}});$("resultImg").src=URL.createObjectURL(await rr.blob());$("resultOverlay").style.display="block";$("resultClose").onclick=()=>$("resultOverlay").style.display="none";$("resultGallery").onclick=()=>{$("resultOverlay").style.display="none";document.querySelector("[data-tab=gallery]").click();};$("resultDownload").onclick=async()=>{await api("/assets/"+ra.id+"/send",{method:"POST",body:"{}"});$("resultDownload").textContent="✓ Фото в чате с ботом";};}catch(e){}}}
else if(job.status==="unknown"){$("genStatus").textContent="Результат уточняется, генерация не потерялась и не спишется дважды.";}
else{$("genStatus").textContent="Не получилось, ресурс возвращён. Попробуй другой образ."+(job.error_code?" ("+job.error_code+")":"");await refresh();}
}catch(e){$("genStatus").textContent=e.network?"Связь оборвалась — результат неизвестен. Не нажимай «Создать» сразу повторно: проверь галерею через минуту, генерация могла дойти и не спишется дважды.":e.message==="age_confirmation_required"?(ageConfirmed=false,updateAgeGate(),"Подтверди, что тебе есть 18 лет. Генерация не запущена, ресурс не списан."):e.message==="pair_consent_required"?"Поставь галочку подтверждения: оба совершеннолетние и есть разрешение использовать оба фото. Генерация не запущена, ресурс не списан.":e.message==="model_removed"?"Высокое качество: 2 обычных фото в день бесплатно, дальше 10 кредитов, пара — 12. Обнови приложение и попробуй ещё раз.":e.message==="pair_not_free"?"Пара из двух фото не входит в бесплатные и стоит 12 кредитов. Генерация не запущена, ресурс не списан.":e.message==="boss_paid_daily_limit"?"Дневной лимит платных генераций босса исчерпан.":e.message.startsWith("upload_")?"Фото не дошло или повреждено. Загрузи фото ещё раз — ресурс не списан.":"Не получилось ("+e.message+"). Проверь галерею и баланс перед повтором.";refresh().catch(()=>{});}finally{updatePairState();}};
let asstMode="chat";document.querySelectorAll("[data-mode]").forEach(b=>b.onclick=()=>asstMode=b.dataset.mode);
$("asstSend").onclick=async()=>{try{const r=await api("/assistant",{method:"POST",headers:{"Idempotency-Key":crypto.randomUUID()},body:JSON.stringify({message:$("asstText").value,mode:asstMode})});$("asstOut").textContent=r.text;$("asstCopy").style.display="block";$("asstCopy").onclick=()=>{navigator.clipboard&&navigator.clipboard.writeText(r.text);$("asstCopy").textContent="✓ Скопировано";};renderBalances(r.balances);}catch(e){$("asstOut").textContent=e.message==="assistant_unavailable"?"Помощник временно недоступен, сообщение не списано.":"Помощник взял честную паузу: бесплатный пул ответов на сегодня исчерпан, сообщение не списалось. Попробуй позже. ("+e.message;}};
document.querySelectorAll("[data-buy]").forEach(b=>b.onclick=async()=>{try{const o=await api("/orders",{method:"POST",body:JSON.stringify({packageCode:b.dataset.buy})});if(o.invoice_link&&tg&&tg.openInvoice){tg.openInvoice(o.invoice_link,st=>{if(st==="paid")refresh();});}else alert("Оплата откроется внутри Telegram.");}catch(e){alert("Помощник взял честную паузу: бесплатный пул ответов на сегодня исчерпан, сообщение не списалось. Попробуй позже. ("+e.message);}});
$("refShare").onclick=()=>{const link="https://t.me/PhotoDrotsBot?start="+(referralCode||"");if(tg&&tg.openTelegramLink)tg.openTelegramLink("https://t.me/share/url?url="+encodeURIComponent(link));else prompt("Ссылка для друга",link);};
$("deleteAccount").onclick=async()=>{if(confirm("Удалить аккаунт, фото и баланс? Это нельзя отменить.")){await api("/account",{method:"DELETE"});$("status").textContent="Аккаунт удалён.";}};
document.querySelectorAll("nav button").forEach(b=>b.onclick=()=>{document.querySelectorAll("nav button").forEach(x=>x.classList.remove("on"));b.classList.add("on");["home","gallery","assistant","profile"].forEach(t=>$("tab-"+t).hidden=t!==b.dataset.tab);$("homehead").style.display=b.dataset.tab==="home"?"":"none";window.scrollTo(0,0);});
$("ageConfirm").onchange=()=>{const b=$("ageConfirmBtn");b.disabled=!$("ageConfirm").checked;b.style.opacity=b.disabled?"0.45":"1";};
$("ageConfirmBtn").onclick=async()=>{if(!$("ageConfirm").checked)return;$("ageConfirmBtn").disabled=true;try{const r=await api("/age-confirm",{method:"POST",body:JSON.stringify({confirmed:true})});ageConfirmed=!!r.user.age_confirmed;updateAgeGate();$("genStatus").textContent="Возраст подтверждён. Можно создавать фото.";}catch(e){$("ageStatus").textContent="Не получилось подтвердить. Попробуй ещё раз.";$("ageConfirmBtn").disabled=false;}};
refresh();
</script></body></html>`;
}

export function legalHtml(kind) {
  const title = kind === "terms" ? "Условия использования" : "Политика приватности";
  const body = kind === "terms" ? `
<p>«Фото генератор &Dr» создаёт фото по твоему описанию и загруженному фото с помощью внешних ИИ-моделей.</p>
<p>Бесплатно: 2 обычных фото в день высокого качества без подписи, каждое возвращается через 24 часа после использования; пара из двух фото в бесплатные не входит. Также бесплатно 10 сообщений помощника, каждое возвращается через 24 часа. Дальше обычное фото стоит 10 кредитов, пара из двух фото — 12 кредитов. Старый билет за друга можно потратить на одно фото высокого качества или открытие старого кадра с подписью чистым без подписи в размере 512×512; без билета открытие старого кадра стоит 7 кредитов.</p>
<p>Тарифы: 10 Stars — 10 кредитов, 12 Stars — 12 кредитов, 100 Stars — 100 кредитов и 100 сообщений помощника. За приглашённого друга, который впервые купит любой пакет за Stars, пригласившему начисляется +5 кредитов один раз за друга; просто за Start награды нет. Купленное не сгорает. Возврат Stars возможен только при непотраченных ресурсах; при частично потраченных — по решению поддержки.</p>
<p>Запрещено загружать чужие фото без согласия, фото несовершеннолетних для сексуализированных образов и любой незаконный контент. Модерация может отклонить запрос; при отказе ресурс возвращается.</p>
<p>Результат ИИ может отличаться от ожидания. Проверяй фото перед публикацией.</p>` : `
<p>Мы храним: твой Telegram ID, баланс, историю генераций и созданные фото, чтобы работала галерея. Все готовые фото хранятся 180 дней, затем удаляются.</p>
<p>Загруженное исходное фото передаётся провайдеру генерации Meta Muse Image 2 только для создания результата и по умолчанию не хранится у нас после завершения задания.</p>
<p>Сообщения помощнику обрабатывают Groq, OpenRouter или Google Gemini. Не отправляй пароли, документы и чужие личные данные.</p>
<p>Ты можешь удалить фото или весь аккаунт в профиле приложения. При удалении аккаунта фото, баланс и история удаляются; записи об оплате Stars могут сохраняться в обезличенном виде для учёта.</p>
<p>Вопросы и запросы на удаление: omeljans@icloud.com.</p>
<p>Мы не продаём личные данные и не используем твои фото для рекламы без твоего согласия.</p>`;
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Фото генератор &Dr</title><style>body{background:#14100c;color:#f5ead6;font-family:system-ui,sans-serif;padding:20px;line-height:1.55}h1{color:#e8c476;font-family:Georgia,serif}a{color:#e8c476}</style></head><body><h1>${title}</h1>${body}<p><a href="/public/app">← В приложение</a></p></body></html>`;
}
