# Независимый клиент Filmix для VFM

Клиент использует стандартные модули Node.js и четыре файла из каталога `service`. На Windows он проверен в Node.js 22.14.0, на LG — в штатном Node.js 0.12.2. Для применения в VFM пакетный интерфейс обращается к клиенту через нативную службу webOS. Файл `client.js` не предназначен для прямой загрузки скриптом из браузера.

Запускайте команды из корня папки с `api`, `service` и `test`. Для локальных тестов нужен Node.js 20 или новее.

```powershell
node --test test/filmix-api.test.cjs
node -e "require('./api/client').createClient().catalog({page:1,category:'s0'},function(e,r){if(e){console.error(e.code,e.status);process.exitCode=1;return;}console.log('HTTP '+r.status+', карточек '+(r.cards.match(/<article\b/gi)||[]).length);});"
```

Публичный каталог работает без учётных данных. Для входа приложение передаёт значения из формы в `signIn(login, password, callback)` во время выполнения. По умолчанию сессия живёт в памяти процесса. Для восстановления между запусками вызывающий код может передать `createClient({ store: ... })`, где `read()` возвращает карту cookies, а `write(cookies)` и `remove()` возвращают `true` при успехе. Хранилище получает секреты сеанса. Храните их с ограниченным доступом, без вывода в терминал и без добавления в Git.

Все методы используют обратный вызов `callback(error, result)`. При ошибке доступны `error.code` и `error.status`, если получен HTTP-ответ.

| Метод | Входные данные и результат |
|---|---|
| `signIn`, `restore`, `logout` | Состояние с полями `active`, `remembered` и `status`. Восстановление проверяется на Filmix.gg. Выход локальный. |
| `profile(callback)` | `plan`, `pro`, `proPlus`, `loyal`. |
| `catalog(params, callback)` | `page`, необязательные `category` и `genre`. Категории `s0`, `s7`, `s14`, `s93` означают фильмы, сериалы, мультфильмы и мультсериалы. Жанр задаётся как `web-triller` для раздела фильмов. Результат содержит фрагменты `cards` и `navigation`. При отображении разбирайте данные и извлекайте поля, не вставляйте полученный HTML напрямую в страницу. |
| `search(query, page, callback)` | Текст от двух символов и номер страницы. Пакет HTML с карточками и признаками `empty` и `next` при наличии. |
| `catalogByRating(params, callback)` | `{ year: 2024, direction: 'desc', page: 1 }`. Пакет HTML и `ratings`, массив `{ id, signed, likes, dislikes }`. |
| `translationFilters(selections, callback)` | Массив выбранных `{ group, id, label }`. Результат — массив переводов `{ id, label }`. |
| `sources(card, callback)` | Числовой `id` и канонический `page` карточки на Filmix.gg. Ответ содержит `tracks` с переводами и доступными вариантами; для сериала у дорожки есть сезон и серия. URL источника и данные сессии исключайте из журналов. |

Контракты, фактические проверки и нерешённые направления описаны в [FILMIX_API.md](../FILMIX_API.md), [API_TEST_MATRIX.md](../API_TEST_MATRIX.md) и [API_RESEARCH.md](../API_RESEARCH.md).
