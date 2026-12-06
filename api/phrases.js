// Sprint phrases: the single list the leaderboard mode is played on.
// The server (api/scores.js) only trusts these texts: it looks a result up by
// phraseId and recomputes the speed from the phrase length itself.
//
// index.html keeps a copy of the same JSON (only the indentation differs)
// between the same PHRASES:BEGIN / PHRASES:END markers (the page is one static file that must
// also work on GitHub Pages without the API, so it cannot import this module).
// After editing either copy run:  node scripts/check-phrases.mjs
// It fails if the two copies differ or a phrase breaks the rules: 30-40 per
// language, 60-90 characters, letters / spaces / commas only, a capital first
// letter, one full stop at the end, no ё and no apostrophes, unique ids.
// Never reuse or renumber an id: stored results point to it.
export const PHRASES = /* PHRASES:BEGIN */{
  "en": {
    "en01": "The morning bus was late again, so we walked to school and talked about music.",
    "en02": "My little brother really wants a dog, but our flat is too small for a big one.",
    "en03": "We stayed up late watching a movie and forgot to finish our homework for today.",
    "en04": "She always orders the same pizza, even when the menu has something new and fun.",
    "en05": "After the rain stopped, the whole street smelled like wet grass and fresh coffee.",
    "en06": "I lost my phone on the train and found it later under the seat in front of me.",
    "en07": "Our team trained every evening this week, and the coach finally looked happy.",
    "en08": "He said the test would be easy, but the last question took me twenty minutes.",
    "en09": "Let us meet near the old cinema at six and decide where to go for dinner.",
    "en10": "The new game looks great, but my laptop gets really hot after about an hour.",
    "en11": "Grandma sent us a box of apples from her garden and a long letter written by hand.",
    "en12": "Every summer we go to the lake, swim until dark and cook dinner on a small fire.",
    "en13": "I tried to learn the guitar last year, but my fingers hurt after every lesson.",
    "en14": "The library is quiet in the morning, so I usually read there before my classes.",
    "en15": "My friend can solve the cube in less than a minute without looking at any notes.",
    "en16": "We missed the last train home and had to wait for a taxi in the cold wind.",
    "en17": "Please send me the photos from the party, I want to print a few of them.",
    "en18": "The cat sleeps on my keyboard every time I try to write something important.",
    "en19": "If the weather is nice tomorrow, we can ride our bikes along the river together.",
    "en20": "Nobody in our class knew the answer, so the teacher gave us one more day.",
    "en21": "I made pancakes for breakfast, but half of them stuck to the old frying pan.",
    "en22": "The concert was so loud that my ears were ringing all the way back home.",
    "en23": "Our neighbor plays the piano every night, and honestly it sounds very nice.",
    "en24": "I always forget my umbrella on the days when it rains the most, like today.",
    "en25": "We built a small robot for the science fair, and it almost worked on the first try.",
    "en26": "My sister painted her room bright green, and now she already wants to change it.",
    "en27": "The shop near our house sells fresh bread, sweet buns and very good black tea.",
    "en28": "Last winter the snow was so deep that our school was closed for three whole days.",
    "en29": "He practiced his speech in front of the mirror until he knew every single word.",
    "en30": "When the lights went out, we told scary stories and drank hot tea in the dark.",
    "en31": "I want to visit a big city one day and walk around it for a whole week.",
    "en32": "The football match ended late, so the streets were full of loud and happy fans."
  },
  "uk": {
    "uk01": "Зранку автобус знову запізнився, тому ми пішли до школи пішки й балакали.",
    "uk02": "Мій молодший брат дуже хоче собаку, але наша квартира для неї замала.",
    "uk03": "Ми довго дивилися фільм і зовсім забули про домашнє завдання на завтра.",
    "uk04": "Після дощу на вулиці пахло мокрою травою, свіжим хлібом і гарячою кавою.",
    "uk05": "Я забув телефон у метро, але добра людина віддала його мені на виході.",
    "uk06": "Наша команда тренувалася щовечора, і тренер нарешті задоволено усміхнувся.",
    "uk07": "Учитель обіцяв простий тест, але останнє питання забрало в мене пів години.",
    "uk08": "Давай зустрінемося біля старого кінотеатру о шостій і вирішимо, де вечеряти.",
    "uk09": "Нова гра виглядає чудово, але мій ноутбук дуже гріється вже за годину.",
    "uk10": "Бабуся надіслала нам коробку яблук із саду і довгий лист, написаний від руки.",
    "uk11": "Щоліта ми їздимо на озеро, купаємося до темряви і смажимо картоплю.",
    "uk12": "Торік я вчився грати на гітарі, але дуже швидко втомився від довгих уроків.",
    "uk13": "У бібліотеці вранці дуже тихо, тому я зазвичай читаю там перед заняттями.",
    "uk14": "Мій друг збирає кубик менш ніж за хвилину і навіть не дивиться на нього.",
    "uk15": "Ми спізнилися на останній потяг і довго чекали таксі на холодному вітрі.",
    "uk16": "Надішли мені, будь ласка, фотографії зі свята, хочу роздрукувати кілька.",
    "uk17": "Кіт завжди спить на клавіатурі, коли мені треба терміново написати лист.",
    "uk18": "Якщо завтра буде гарна погода, ми всі разом поїдемо кататися на велосипедах.",
    "uk19": "Ніхто в класі не знав відповіді, тому вчитель дав нам ще один тиждень.",
    "uk20": "Я приготував млинці на сніданок, але половина прилипла до старої пательні.",
    "uk21": "Концерт був такий гучний, що в мене дзвеніло у вухах аж до самого дому.",
    "uk22": "Сусід грає на піаніно щовечора, і чесно кажучи, звучить це дуже гарно.",
    "uk23": "Я завжди забуваю парасольку саме тоді, коли починається сильний дощ.",
    "uk24": "Ми зібрали маленького робота для шкільної виставки, і він майже працював.",
    "uk25": "Сестра пофарбувала стіни у своїй кімнаті в яскравий колір і вже шкодує.",
    "uk26": "У магазині біля дому завжди свіжий хліб, солодкі булочки і смачний чай.",
    "uk27": "Минулої зими було так багато снігу, що школу закрили на цілих три дні.",
    "uk28": "Він репетирував промову перед дзеркалом, доки не вивчив кожне слово.",
    "uk29": "Коли вимкнули світло, ми розповідали страшні історії і пили гарячий чай.",
    "uk30": "Колись я хочу поїхати у велике місто і гуляти ним цілий тиждень поспіль.",
    "uk31": "Футбольний матч закінчився пізно, і на вулицях було повно вболівальників.",
    "uk32": "Мама попросила купити молоко, але я повернувся додому з морозивом і сиром."
  },
  "ru": {
    "ru01": "Утром автобус опять опоздал, поэтому мы пошли в школу пешком и болтали.",
    "ru02": "Мой младший брат очень хочет собаку, но наша квартира слишком маленькая.",
    "ru03": "Мы долго смотрели фильм и совсем забыли про домашнее задание на завтра.",
    "ru04": "После дождя на улице пахло мокрой травой, свежим хлебом и горячим кофе.",
    "ru05": "Я забыл телефон в метро, но добрый человек отдал его мне на выходе.",
    "ru06": "Наша команда тренировалась каждый вечер, и тренер наконец улыбнулся.",
    "ru07": "Учитель обещал простой тест, но последний вопрос занял у меня полчаса.",
    "ru08": "Давай встретимся у старого кинотеатра в шесть и решим, где поужинать.",
    "ru09": "Новая игра выглядит отлично, но мой ноутбук сильно греется через час.",
    "ru10": "Бабушка прислала нам коробку яблок из сада и длинное письмо от руки.",
    "ru11": "Каждое лето мы ездим на озеро, купаемся до темноты и жарим картошку.",
    "ru12": "В прошлом году я учился играть на гитаре, но быстро устал от уроков.",
    "ru13": "В библиотеке утром очень тихо, поэтому я читаю там перед занятиями.",
    "ru14": "Мой друг собирает кубик меньше чем за минуту и даже не смотрит на него.",
    "ru15": "Мы опоздали на последний поезд и долго ждали такси на холодном ветру.",
    "ru16": "Пришли мне, пожалуйста, фотографии с праздника, хочу распечатать пару.",
    "ru17": "Кот всегда спит на клавиатуре, когда мне нужно срочно написать письмо.",
    "ru18": "Если завтра будет хорошая погода, мы поедем кататься на велосипедах.",
    "ru19": "Никто в классе не знал ответа, поэтому учитель дал нам время до пятницы.",
    "ru20": "Я приготовил блины на завтрак, но половина прилипла к старой сковороде.",
    "ru21": "Концерт был таким громким, что у меня звенело в ушах до самого дома.",
    "ru22": "Сосед играет на пианино каждый вечер, и честно говоря, звучит красиво.",
    "ru23": "Я всегда забываю зонтик именно в те дни, когда начинается сильный дождь.",
    "ru24": "Мы собрали маленького робота для школьной выставки, и он почти работал.",
    "ru25": "Сестра покрасила стены в своей комнате в яркий цвет и уже жалеет об этом.",
    "ru26": "В магазине рядом с домом всегда свежий хлеб, сладкие булочки и хороший чай.",
    "ru27": "Прошлой зимой было так много снега, что школу закрыли на целых три дня.",
    "ru28": "Он репетировал речь перед зеркалом, пока не выучил каждое слово наизусть.",
    "ru29": "Когда отключили свет, мы рассказывали страшные истории и пили горячий чай.",
    "ru30": "Однажды я хочу поехать в большой город и гулять по нему целую неделю.",
    "ru31": "Футбольный матч закончился поздно, и на улицах было много болельщиков.",
    "ru32": "Мама попросила купить молоко, но я вернулся домой с мороженым и сыром."
  }
}/* PHRASES:END */;

// id -> text, for lookups (null prototype: an id can never hit Object.prototype).
export const PHRASE_TEXT = Object.create(null);
for (const lang of Object.keys(PHRASES)) {
  for (const id of Object.keys(PHRASES[lang])) PHRASE_TEXT[id] = PHRASES[lang][id];
}

// Every file in api/ becomes a Vercel function; this one answers with the
// public phrase list instead of failing for lack of a handler.
export default function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
  return res.status(200).json({ phrases: PHRASES });
}
