// The side of the road everybody drives on, and the colour of the line between the two directions: from the place alone, block by block.
import assert from "node:assert/strict";

/** Name, latitude, longitude. Many are close to a border: one of them on each side. There is at least one for every box and outline of side.js. */
const cities = (text) => text.trim().split(/\s*;\s*/).map((l) => { const [name, lat, lon] = l.trim().split(" "); return [name.replaceAll("_", " "), Number(lat), Number(lon)]; });
const LEFT = cities(`London 51.5 -0.12; Tokyo 35.66 139.7; Sydney -33.87 151.2; Hong_Kong 22.28 114.16; Nairobi -1.29 36.82; Mumbai 19.07 72.88; Dublin 53.35 -6.26;
  Yuen_Long 22.44 114.03; Lok_Ma_Chau 22.51 114.07; Sha_Tau_Kok 22.54 114.22; Macao 22.19 113.54; Lahore 31.55 74.34; Dhaka 23.79 90.41; Teknaf 20.86 92.3; Kathmandu 27.71 85.32; Thimphu 27.47 89.64;
  Bangkok 13.75 100.5; Nong_Khai 17.88 102.74; Mae_Sai 20.43 99.88; Aranyaprathet 13.69 102.5; Singapore 1.29 103.85; Kota_Kinabalu 5.98 116.07; Dili -8.55 125.57; Jayapura -2.53 140.72; Port_Moresby -9.48 147.15;
  Kampala 0.35 32.58; Chirundu_(Zambia) -16.03 28.85; Livingstone -17.85 25.86; Oshikango -17.4 15.89; Mbeya -8.9 33.46; Moyale_(Kenya) 3.5 39.05; Cape_Town -33.92 18.42; Port_Louis -20.16 57.5; Jamestown -15.93 -5.72;
  Georgetown 6.8 -58.16; Lethem 3.38 -59.8; Paramaribo 5.85 -55.2; Kingston 17.97 -76.79; Nassau 25.06 -77.35; Port_of_Spain 10.66 -61.51; Hamilton 32.29 -64.78; St_Thomas 18.34 -64.93; St_Croix 17.73 -64.75; Tortola 18.43 -64.62;
  Valletta 35.9 14.51; Nicosia 35.17 33.36; St_Helier 49.18 -2.11; Dover 51.13 1.31; Lerwick 60.15 -1.15; Naha 26.21 127.68; Tsushima 34.2 129.29; Nemuro 43.33 145.58; Sapporo 43.06 141.35; Fukuoka 33.59 130.4;
  Auckland -36.85 174.76; Suva -18.14 178.44; Apia -13.83 -171.76; Honiara -9.43 159.95; Christmas_Island -10.42 105.68; Stanley -51.7 -57.85;
  Plymouth 50.37 -4.14; Eastbourne 50.77 0.28; Fukue 32.69 128.84; Chichijima 27.09 142.19; Lata -10.72 165.8; Waitangi -43.95 -176.56; Lakeba -18.24 -178.81; Nuku'alofa -21.14 -175.2; Avarua -21.21 -159.78;
  Alofi -19.05 -169.92; Kingston_(Norfolk_Island) -29.05 167.97; Lord_Howe_Island -31.55 159.08; Tarawa 1.33 172.98; Yaren -0.55 166.92; Funafuti -8.52 179.2; Kanton -2.8 -171.68; Kiritimati 1.98 -157.47;
  Tabuaeran 3.85 -159.36; Nukunonu -9.2 -171.85; Adamstown -25.07 -130.1; Cocos_Islands -12.19 96.83; Sabang 5.89 95.32; Langsa 4.47 97.97; Medan 3.59 98.67; Sandakan 5.84 118.12; Kuching 1.55 110.34;
  Manado 1.49 124.84; Morotai 2.3 128.55; Miangas 5.55 126.58; Male 4.18 73.51; Kavaratti 10.57 72.64; Colombo 6.93 79.85; Port_Blair 11.62 92.73; Victoria -4.62 55.45; Clarence_Town 23.1 -74.98;
  Cockburn_Town 21.46 -71.14; George_Town 19.29 -81.38; The_Valley 18.22 -63.05; Basseterre 17.3 -62.72; Roseau 15.3 -61.39; Castries 14.01 -60.99; Ascension -7.93 -14.42; Tristan_da_Cunha -37.07 -12.31;
  Grytviken -54.28 -36.51`);
const RIGHT = cities(`Paris 48.85 2.35; Shenzhen 22.54 114.06; Austin 30.27 -97.74; New_York 40.71 -74.01; Zhuhai 22.27 113.57; Futian_Port 22.523 114.06; Calais 50.95 1.86; Boulogne 50.72 1.61; Cherbourg 49.64 -1.62; Lisbon 38.71 -9.13;
  Zaranj 30.96 61.86; Zahedan 29.5 60.86; Kabul 34.53 69.17; Torkham_(Afghanistan) 34.15 71.05; Maungdaw 20.82 92.37; Yangon 16.8 96.15; Tachileik 20.46 99.88; Vientiane 17.97 102.61; Poipet 13.66 102.57; Phnom_Penh 11.56 104.92;
  Davao 7.07 125.61; Zamboanga 6.91 122.08; Taipei 25.03 121.56; Busan 35.16 129.16; Seoul 37.56 126.98; Vladivostok 43.11 131.88; Yuzhno-Kurilsk 44.02 145.86;
  Luanda -8.81 13.23; Lubumbashi -11.66 27.48; Santa_Clara_(Angola) -17.36 15.9; Kigali -1.95 30.06; Bujumbura -3.38 29.36; Goma -1.68 29.22; Mogadishu 2.05 45.32; Moyale_(Ethiopia) 3.55 39.05; Juba 4.85 31.6; Antananarivo -18.88 47.51;
  San_Juan 18.47 -66.11; Culebra 18.31 -65.3; Santo_Domingo 18.47 -69.9; Havana 23.11 -82.37; Miami 25.76 -80.19; Caracas 10.49 -66.88; Boa_Vista 2.82 -60.67; Cayenne 4.92 -52.31; Saint-Laurent-du-Maroni 5.5 -54.03;
  Philipsburg 18.02 -63.05; Pointe-a-Pitre 16.24 -61.53; Fort-de-France 14.61 -61.07; Pago_Pago -14.28 -170.7; Papeete -17.54 -149.57; Noumea -22.27 166.45; Port_Vila -17.73 168.32; Guam 13.47 144.75;
  Macuro 10.65 -61.94; Aruba 12.52 -70.03; Saipan 15.19 145.74`);
const YELLOW = cities(`Austin 30.27 -97.74; New_York 40.71 -74.01; Vancouver 49.28 -123.12; Anchorage 61.22 -149.9; St_John's 47.56 -52.71; Iqaluit 63.75 -68.52; Mexico_City 19.43 -99.13; Havana 23.11 -82.37; San_Juan 18.47 -66.11;
  St_Thomas 18.34 -64.93; Bridgetown 13.1 -59.61; Georgetown 6.8 -58.16; Corriverton 5.88 -57.14; Oiapoque 3.84 -51.83; Gambell 63.78 -171.73; Honolulu 21.31 -157.86; Guam 13.47 144.75; Pago_Pago -14.28 -170.7;
  Panama 8.98 -79.52; Bogota 4.71 -74.07; Cucuta 7.89 -72.5; Quito -0.18 -78.47; Lima -12.05 -77.04; Tacna -18.01 -70.25; La_Paz -16.5 -68.15; Villazon -22.08 -65.59; Asuncion -25.28 -57.63;
  Encarnacion -27.33 -55.87; Foz_do_Iguacu -25.53 -54.58; Sao_Paulo -23.55 -46.63; Porto_Alegre -30.03 -51.23; Uruguaiana -29.76 -57.08; Boa_Vista 2.82 -60.67; Fernando_de_Noronha -3.84 -32.41;
  Hamilton 32.29 -64.78; Oslo 59.91 10.75; Halden 59.12 11.39; Trondheim 63.43 10.4; Narvik 68.44 17.43; Kirkenes 69.73 30.05; Tromso 69.65 18.96; Stavanger 58.97 5.73; Rost 67.52 12.11; Seoul 37.56 126.98;
  Busan 35.16 129.16; Jeju 33.5 126.53; Beijing 39.9 116.4; Shanghai 31.23 121.47; Guangzhou 23.13 113.26; Shenzhen 22.54 114.06; Zhuhai 22.27 113.57; Chengdu 30.66 104.07; Lhasa 29.65 91.1; Urumqi 43.83 87.6;
  Kashgar 39.47 75.99; Harbin 45.75 126.65; Manzhouli 49.6 117.44; Heihe 50.24 127.5; Dandong 40.12 124.38; Langtou 40.04 124.33; Dalian 38.91 121.61; Haikou 20.04 110.2; Taipei 25.03 121.56;
  Kaohsiung 22.63 120.3; Kinmen 24.43 118.32; Hanoi 21.03 105.85; Lao_Cai 22.48 103.97; Da_Nang 16.05 108.2; Ho_Chi_Minh_City 10.78 106.7; Phu_Quoc 10.22 103.96; Vientiane 17.97 102.61; Phnom_Penh 11.56 104.92;
  Bangkok 13.75 100.5; Mae_Sot 16.71 98.57; Phuket 7.88 98.39; Hat_Yai 7.01 100.47; Nairobi -1.29 36.82; Mombasa -4.05 39.67; Lamu -2.27 40.9; Moyale_(Kenya) 3.5 39.05; Dubai 25.2 55.27; Abu_Dhabi 24.45 54.38;
  Al_Ain 24.21 55.74; Fujairah 25.13 56.33; Amman 31.95 35.93; Aqaba 29.53 35.0; Beirut 33.89 35.5; Tripoli_(Lebanon) 34.44 35.84; Dili -8.55 125.57; Pante_Macassar -9.2 124.36; Koror 7.34 134.48;
  Kolonia 6.96 158.21; Colonia_(Yap) 9.51 138.13; Majuro 7.09 171.38; Longyearbyen 78.22 15.65; Olonkinbyen 70.92 -8.72;
  Utqiagvik 71.29 -156.79; Resolute 74.7 -94.83; Shemya 52.72 174.11; Antigua 17.12 -61.85; Tortola 18.43 -64.62`);
const WHITE = cities(`London 51.5 -0.12; Paris 48.85 2.35; Berlin 52.52 13.4; Tokyo 35.66 139.7; Sydney -33.87 151.2; Auckland -36.85 174.76; Hong_Kong 22.28 114.16; Sha_Tau_Kok 22.54 114.22; Macao 22.19 113.54; Mumbai 19.07 72.88;
  Lisbon 38.71 -9.13; Reykjavik 64.15 -21.94; Buenos_Aires -34.6 -58.38; Montevideo -34.9 -56.19; Cayenne 4.92 -52.31; Saint-Laurent-du-Maroni 5.5 -54.03; Albina 5.5 -54.06; Paramaribo 5.85 -55.2;
  Nieuw_Nickerie 5.95 -56.99; Fort-de-France 14.61 -61.07; Pointe-a-Pitre 16.24 -61.53; Marigot 18.07 -63.08; Saint-Pierre 46.78 -56.18; Oranjestad 12.52 -70.03; Willemstad 12.11 -68.93;
  Oranjestad_(Statia) 17.48 -62.98; Kingston 17.97 -76.79; George_Town 19.29 -81.38; Nassau 25.06 -77.35; Port_Nelson 23.65 -74.84; Clarence_Town 23.1 -74.98; Matthew_Town 20.95 -73.67;
  Port_of_Spain 10.66 -61.51; Scarborough 11.18 -60.74; Provideniya 64.42 -173.23; Santiago -33.45 -70.67; Arica -18.47 -70.3; La_Quiaca -22.11 -65.6; Clorinda -25.29 -57.72; Posadas -27.38 -55.9;
  Puerto_Iguazu -25.61 -54.57; Paso_de_los_Libres -29.71 -57.09; Ushuaia -54.8 -68.3; Caracas 10.49 -66.88; San_Cristobal 7.77 -72.22; Maracaibo 10.65 -71.64; Santa_Elena 4.6 -61.11; Porlamar 10.96 -63.85;
  Punto_Fijo 11.7 -70.2; Stromstad 58.94 11.17; Kiruna 67.86 20.23; Karesuando 68.44 22.48; Nikel 69.41 30.23; Skagen 57.72 10.58; Lerwick 60.15 -1.15; Pyongyang 39.03 125.75; Kaesong 37.97 126.55;
  Sinuiju 40.1 124.41; Tsushima 34.2 129.29; Fukuoka 33.59 130.4; Yonaguni 24.47 123.0; Vladivostok 43.11 131.88; Blagoveshchensk 50.28 127.53; Ulaanbaatar 47.92 106.92; Almaty 43.24 76.89;
  Kathmandu 27.71 85.32; Thimphu 27.47 89.64; Tachileik 20.46 99.88; Yangon 16.8 96.15; Kuala_Lumpur 3.14 101.69; Langkawi 6.32 99.85; Kota_Bharu 6.13 102.24; Singapore 1.29 103.85; Manila 14.6 120.98;
  Davao 7.07 125.61; Kupang -10.17 123.61; Atambua -9.11 124.89; Kampala 0.35 32.58; Arusha -3.37 36.68; Moyale_(Ethiopia) 3.55 39.05; Muscat 23.59 58.41; Khasab 26.18 56.25; Madha 25.28 56.32; Doha 25.29 51.53;
  Riyadh 24.71 46.68; Eilat 29.56 34.95; Jerusalem 31.77 35.22; Haifa 32.79 34.99; Damascus 33.51 36.29; Nuuk 64.18 -51.72; Sisimiut 66.94 -53.67; Stanley -51.7 -57.85; Grytviken -54.28 -36.51;
  Papeete -17.54 -149.57; Apia -13.83 -171.76; Hanga_Roa -27.15 -109.43`);

export default ({ test, visit, replies, isStreets }) => {
  const load = () => import("../../../map/public/drop/side.js");
  const wrong = (list, says, right) => list.filter(([, lat, lon]) => says(lat, lon) !== right).map(([name]) => name);

  test("the side of driving: right in every city, on both sides of the borders", async () => {
    const { drivesLeft } = await load();
    assert.deepEqual({ left: wrong(LEFT, drivesLeft, true), right: wrong(RIGHT, drivesLeft, false) }, { left: [], right: [] });
  });
  test("the line between the directions: yellow where it is yellow, white elsewhere", async () => {
    const { paintsYellow } = await load();
    assert.deepEqual({ yellow: wrong(YELLOW, paintsYellow, true), white: wrong(WHITE, paintsYellow, false) }, { yellow: [], white: [] });
  });

  /** For every block: the side its traffic drives on in the engine, and what the renderer is told about its streets. */
  const told = async (search) => {
    const v = await visit({ search });
    await v.page.waitForFunction(() => window.log.cells.size === 5);
    const blocks = await v.page.evaluate(() => window.log.added.map((a) => ({ key: a.key, side: a.side, street: window.log.streets.get(a.key) })));
    return { ...v, blocks };
  };
  test("each block: the engine is told the side, the renderer the side and the colour", async () => {
    for (const [place, search, side, street] of [
      ["Austin", "?lat=30.2672&lon=-97.7431", "right", { left: false, white: false }],
      ["London", "?lat=51.5&lon=-0.1", "left", { left: true, white: true }],
      ["Paris", "?lat=48.8584&lon=2.2945", "right", { left: false, white: true }],
      ["Bangkok", "?lat=13.75&lon=100.5", "left", { left: true, white: false }],
    ]) {
      const v = await told(search);
      assert.deepEqual(v.blocks.map((b) => [b.side, b.street]), Array(5).fill([side, street]), place);
      await v.close();
    }
  });
  test("a border between two blocks: each has its own side and colour", async () => {
    // Hong Kong and Shenzhen, with a river in between. The first block is on the left, so after it the right has to be told again.
    const v = await told("?lat=22.52&lon=114.08");
    assert.equal(v.blocks[0].side, "left");
    const kinds = new Set(v.blocks.map((b) => `${b.side} ${b.street.left ? "left" : "right"} ${b.street.white ? "white" : "yellow"}`));
    assert.deepEqual([...kinds].sort(), ["left left white", "right right yellow"]);
    // From south to north: first Hong Kong, then Shenzhen.
    const column = v.blocks.map((b) => [Number(b.key.split(",")[1]), b.side]).sort((a, b) => a[0] - b[0]).map(([, side]) => side);
    assert.deepEqual(column, [...column].sort(), column.join(" "));
    await v.close();
  });
  test("a better reply that comes later keeps the side and the colour", async () => {
    const poor = replies.scene.toString().replace("Building coverage is partial.", "Building footprints are unavailable for this scene; the road network is retained.");
    let n = 0;
    const v = await visit({ search: "?lat=51.5&lon=-0.1", answer: (url) => (isStreets(url.href) && n++ < 1 ? { status: 200, body: poor } : null) });
    await v.page.waitForFunction(() => window.log.added.length === 6, null, { timeout: 40_000 });
    assert.deepEqual(await v.page.evaluate(() => window.log.added.map((a) => a.side)), Array(6).fill("left"));
    await v.page.waitForFunction(() => window.log.cells.size === 5);
    assert.ok(await v.page.evaluate(() => [...window.log.streets.values()].every((s) => s.left && s.white)));
    await v.close();
  });
  test("a bus for each side comes with the shapes", async () => {
    const v = await visit();
    assert.ok(await v.page.evaluate(() => window.log.kinds.includes(3) && window.log.kinds.includes(4)));
    await v.close();
  });
};
