const catalog = 'VFM-20261212-011';
const extended = 'VFM-20261212-012';
const recovery = 'VFM-20261212-013';
const idPattern = /^VFM-[A-Za-z0-9][A-Za-z0-9._-]{1,75}$/;
const conditionPattern = /^[A-Z][A-Z0-9_-]{1,60}$/;

const plans = {
  [catalog]: [
    { suffix: 'CAT', mode: 'work', scope: 'Используй сохранённый черновик 011. Пакетный HTML-парсер, оригинальный рейтинг, счётчики, пагинация и кэш. Офлайн-fixtures, ES5 и регрессия. Сохрани известный результат CORS и открытые живые проверки.' },
    { suffix: 'LIVE', mode: 'work', depends: [catalog + '.CAT'], conditions: ['VFM_BATCH_ORIGIN_QA'],
      scope: 'Сверь подтверждённый браузерный транспорт пакетного каталога, сортировку и пагинацию. Зафиксируй маршрут, кодировку, Chrome 38, число запросов и остаток матрицы QA.' },
    { mode: 'release', depends: [catalog + '.CAT', catalog + '.LIVE'], conditions: ['VFM_LG_AUTH_QA', 'VFM_LG_CATALOG_QA'] },
  ],
  [extended]: [
    { suffix: 'CONFIG', mode: 'work',
      scope: 'Безопасная конфигурация проверенных web/API origin и тесты смены, отказа и передачи credentials только разрешённому API. Авторизация и выпуск не требуются.' },
    { suffix: 'CAT', mode: 'work', depends: [catalog + '.CAT', extended + '.CONFIG'],
      scope: 'Расширенный каталог, зависимые фильтры, коды и офлайн-матрица без выдуманных параметров. Сверь черновик 011 в отдельной рабочей копии только для чтения.' },
    { suffix: 'LIVE', mode: 'work', depends: [extended + '.CAT'], conditions: ['VFM_COMBINED_CATALOG_QA'],
      scope: 'Проверка точных сортировок, фильтров и страниц по реальному контракту. Покажи раздельные результаты HTTP, моков, Chrome 38 и LG.' },
    { suffix: 'AUTH', mode: 'work', conditions: ['VFM_MAIN_ACCOUNT_EVIDENCE'],
      scope: 'Анализ только обезличенного результата локального тестера основного аккаунта. Раздели mobile/web auth, профиль, подписку, уведомления и проверку разрешённого плеера. AUTH-06A и AUTH-06B оценивай отдельно.' },
    { mode: 'release', depends: [catalog, extended + '.CONFIG', extended + '.LIVE', extended + '.AUTH'],
      conditions: ['VFM_LG_AUTH_QA', 'VFM_LG_CATALOG_QA', 'VFM_LG_PLAYER_QA'] },
  ],
  [recovery]: [{ mode: 'recovery' }],
};

function csv(body, label, pattern) {
  const row = body.split(/\r?\n/).find(line => line.startsWith('- ' + label + ':'));
  if (!row) return [];
  const values = row.slice(row.indexOf(':') + 1).trim().split(/[\s,]+/).filter(Boolean);
  return values.every(value => pattern.test(value)) ? [...new Set(values)] : null;
}

function jobs(task, sha) {
  const modes = csv(task.body, 'Режим', /^(RELEASE|WORK|RECOVERY)$/);
  const depends = csv(task.body, 'Зависит от', idPattern);
  const conditions = csv(task.body, 'Условия', conditionPattern);
  if (!modes || modes.length > 1 || !depends || !conditions) return [];
  const recipe = Object.hasOwn(plans, task.id) ? plans[task.id] : [{ mode: (modes[0] || 'RELEASE').toLowerCase() }];
  return recipe.map(step => ({
    id: step.suffix ? task.id + '.' + step.suffix : task.id,
    sha,
    mode: step.mode,
    ...(step.suffix && { parent: task.id }),
    ...(step.scope && { scope: step.scope }),
    depends: [...new Set([...(step.depends || []), ...depends])],
    conditions: [...new Set([...(step.conditions || []), ...conditions])],
  }));
}

function eligibility(item, completed, work, confirmed) {
  const depends = (item.depends || []).filter(id => !completed.has(id) && !Object.hasOwn(work, id));
  const conditions = (item.conditions || []).filter(name => !Object.hasOwn(confirmed, name));
  return { ready: !depends.length && !conditions.length, depends, conditions };
}

function controls(task) {
  if (task.command === 'RESUME' && idPattern.test(task.taskId)) return { target: task.taskId };
  if (task.command !== 'CONFIRM' || !/^- Доказательство:\s*[^ \t\r\n]/m.test(task.body)) return null;
  const condition = csv(task.body, 'Условие', conditionPattern);
  return condition?.length === 1 ? { condition: condition[0] } : null;
}

module.exports = { jobs, eligibility, controls, idPattern };
