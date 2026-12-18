// O'zbek tili: Lotin ⇄ Кирилл o'girgich
(function () {
  const L2C_MULTI = [
    ["o'", "ў"], ["g'", "ғ"], ["sh", "ш"], ["ch", "ч"],
    ["yo", "ё"], ["yu", "ю"], ["ya", "я"], ["ye", "е"],
  ];
  const L2C = {
    a: "а", b: "б", c: "с", d: "д", e: "е", f: "ф", g: "г", h: "ҳ", i: "и", j: "ж",
    k: "к", l: "л", m: "м", n: "н", o: "о", p: "п", q: "қ", r: "р", s: "с", t: "т",
    u: "у", v: "в", w: "в", x: "х", y: "й", z: "з", "'": "ъ",
  };
  const C2L = {
    а: "a", б: "b", в: "v", г: "g", ғ: "g'", д: "d", ё: "yo", ж: "j", з: "z", и: "i",
    й: "y", к: "k", қ: "q", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s",
    т: "t", у: "u", ў: "o'", ф: "f", х: "x", ҳ: "h", ч: "ch", ш: "sh", щ: "sh",
    ъ: "'", ь: "", ы: "i", э: "e", ю: "yu", я: "ya",
  };
  const isUpper = (ch) => ch !== ch.toLowerCase();
  const isLetter = (ch) => !!ch && ch.toLowerCase() !== ch.toUpperCase();

  // Natijani asl harf katta-kichikligiga moslash
  function matchCase(src, out, nextChar) {
    if (!isUpper(src[0])) return out;
    const allUpper = src.length > 1 ? isUpper(src[1]) : isUpper(nextChar || "");
    return allUpper ? out.toUpperCase() : out[0].toUpperCase() + out.slice(1);
  }

  function toCyrillic(text) {
    text = text.replace(/[’‘`ʻʼ]/g, "'");
    let out = "";
    for (let i = 0; i < text.length; ) {
      const two = text.slice(i, i + 2);
      const multi = L2C_MULTI.find(([l]) => l === two.toLowerCase());
      if (multi) {
        out += matchCase(two, multi[1]);
        i += 2;
        continue;
      }
      const ch = text[i];
      const low = ch.toLowerCase();
      let c = L2C[low];
      if (low === "e" && !isLetter(text[i - 1])) c = "э"; // so'z boshidagi "e" -> "э"
      if (low === "'" && !isLetter(text[i - 1])) c = null; // oddiy qo'shtirnoq
      out += c ? (isUpper(ch) ? c.toUpperCase() : c) : ch;
      i++;
    }
    return out;
  }

  function toLatin(text) {
    let out = "";
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const low = ch.toLowerCase();
      let l = C2L[low];
      if (low === "е") l = isLetter(text[i - 1]) ? "e" : "ye"; // so'z boshida "ye"
      if (low === "ц") l = isLetter(text[i - 1]) ? "ts" : "s";
      out += l === undefined ? ch : l === "" ? "" : matchCase(ch, l, text[i + 1]);
    }
    return out;
  }

  // Matnda kirill harflari ko'p bo'lsa — lotinga, aks holda kirillga
  function convert(text) {
    const cyr = (text.match(/[а-яёўғқҳ]/gi) || []).length;
    const lat = (text.match(/[a-z]/gi) || []).length;
    return cyr > lat ? toLatin(text) : toCyrillic(text);
  }

  window.Translit = { toCyrillic, toLatin, convert };
})();
