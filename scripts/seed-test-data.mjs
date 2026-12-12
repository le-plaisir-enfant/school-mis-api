// Fills a development database with test data for every part of the MIS:
// class teachers, teacher assignments, timetable, students and parents, applications,
// charges and payments, expenses, budgets, marks, report cards, attendance, staff,
// notices, tasks, calendar, messages, documents and website drafts.
//
//   npm run seed:test            (the backend must be running, with SEED_TEST_USERS=true)
//   npm run seed:test -- --marks   only (re)creates teacher assignments, marks and report cards for the pupils already there
//
// Everything is created through the API with the test accounts of the README, so the
// data follows the same rules as data typed into the MIS. Never run it on a real school database.

const API = process.env.API_URL ?? 'http://localhost:4000/api';
const PASSWORD = 'Test@12345';
const FORCE = process.argv.includes('--force');
const MARKS_ONLY = process.argv.includes('--marks');

// ---------- small helpers ----------
const cookies = new Map();
async function request(user, method, path, body) {
  if (user && !cookies.has(user)) {
    const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: user, password: PASSWORD }) });
    if (!r.ok) throw new Error(`Cannot sign in as "${user}" (${r.status}). Set SEED_TEST_USERS=true in .env and restart the backend.`);
    cookies.set(user, r.headers.get('set-cookie').split(';')[0]);
  }
  const form = body instanceof FormData;
  const r = await fetch(API + path, {
    method,
    headers: { ...(form || !body ? {} : { 'Content-Type': 'application/json' }), ...(user ? { cookie: cookies.get(user) } : {}) },
    body: form ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  if (!r.ok) throw Object.assign(new Error(`${method} ${path} as ${user ?? 'public'}: ${r.status} ${text.slice(0, 200)}`), { status: r.status });
  return json;
}
const get = (user, path) => request(user, 'GET', path);
const post = (user, path, body) => request(user, 'POST', path, body ?? {});
/** POST that ignores "already exists", so a second run does not stop half way. */
const postOnce = (user, path, body) => post(user, path, body).catch((e) => (e.status === 409 ? null : Promise.reject(e)));
const all = async (user, path) => (await get(user, `${path}${path.includes('?') ? '&' : '?'}limit=500`)).items;

// Repeatable "random" numbers: the same data is produced on every machine.
let seed = 20262027;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const pickOne = (list) => list[Math.floor(rnd() * list.length)];
const between = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (date, n) => iso(new Date(new Date(`${date}T12:00:00Z`).getTime() + n * 86400_000));
const today = iso(new Date());
/** The last `n` school days (Monday to Friday) before today, oldest first. */
function schoolDays(n) {
  const days = [];
  for (let d = addDays(today, -1); days.length < n; d = addDays(d, -1)) {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (wd >= 1 && wd <= 5) days.unshift(d);
  }
  return days;
}
let step = 0;
const done = (text) => console.log(`${String(++step).padStart(2)}. ${text}`);

// ---------- names ----------
const LAST = ['Uwimana', 'Mugisha', 'Ishimwe', 'Niyonsenga', 'Iradukunda', 'Mutoni', 'Habimana', 'Uwase', 'Nshimiyimana', 'Ingabire', 'Ndayishimiye', 'Umuhoza', 'Byiringiro', 'Kwizera', 'Mukamana', 'Hakizimana', 'Tuyishime', 'Irakoze', 'Nkurunziza', 'Umutesi', 'Rukundo', 'Gasana', 'Kayitesi', 'Manzi', 'Shema', 'Teta', 'Ganza', 'Keza', 'Cyusa', 'Isaro'];
const GIRLS = ['Ange', 'Belise', 'Carine', 'Divine', 'Ella', 'Gloria', 'Honorine', 'Joyeuse', 'Kevine', 'Liliane', 'Nadia', 'Odile', 'Pascaline', 'Queen', 'Sonia', 'Vanessa', 'Yvette', 'Aline', 'Bella', 'Chanelle'];
const BOYS = ['Alain', 'Bruno', 'Cedric', 'David', 'Elvis', 'Fabrice', 'Gilbert', 'Herve', 'Innocent', 'Jules', 'Kevin', 'Landry', 'Moise', 'Nelson', 'Olivier', 'Prince', 'Robert', 'Samuel', 'Thierry', 'Yves'];
const MEN = ['Jean Bosco', 'Emmanuel', 'Theogene', 'Vincent', 'Callixte', 'Damascene', 'Felicien', 'Augustin', 'Pierre', 'Faustin'];
const WOMEN = ['Marie Claire', 'Beatrice', 'Immaculee', 'Jeanne', 'Vestine', 'Speciose', 'Alphonsine', 'Dative', 'Chantal', 'Agnes'];
const PLACES = [
  ['Kigali City', 'Gasabo', 'Rusororo', 'Nyagahinga', 'Kabuga'],
  ['Kigali City', 'Gasabo', 'Rusororo', 'Kabuga I', 'Kalisimbi'],
  ['Kigali City', 'Gasabo', 'Ndera', 'Rudashya', 'Akamusare'],
  ['Kigali City', 'Kicukiro', 'Masaka', 'Gako', 'Butare'],
  ['Eastern', 'Rwamagana', 'Muyumbu', 'Nyarukombe', 'Rugarama'],
];
const phone = () => `078${between(1000000, 9999999)}`;
const nationalId = (year, male) => `1${year}${male ? 8 : 7}${between(1000000, 9999999)}0${between(10, 99)}`;

// ---------- start ----------
await get(null, '/public/website').catch(() => {
  throw new Error(`The backend does not answer at ${API}. Start it first (npm run start:dev).`);
});
const existing = (await get('admin', '/students?limit=1')).total;
if (existing >= 20 && !FORCE && !MARKS_ONLY) {
  console.log(`There are already ${existing} students, so the test data was not added again.\nRun "npm run seed:test -- --force" to add another set anyway.`);
  await new Promise((r) => setTimeout(r, 200)); // lets the connections close first (Windows)
  process.exit(0);
}

const classes = (await all('lower.admin', '/classes')).sort((a, b) => a.level.sortOrder - b.level.sortOrder);
const subjects = await all('lower.admin', '/subjects');
const year = (await all('lower.admin', '/academic-years')).find((y) => y.isCurrent);
const term = (await all('lower.admin', '/terms')).find((t) => t.isCurrent);
const users = await get('admin', '/users/directory');
const teachers = users.filter((u) => u.roleKey === 'TEACHER');
if (!classes.length || !subjects.length || !year || !term) throw new Error('Classes, subjects, the current academic year and the current term must exist first.');
if (teachers.length < 12) throw new Error('The extra teacher accounts are missing. Set SEED_TEST_USERS=true in .env and restart the backend.');
// The lessons of each class come from its report booklet (Academics → Levels → Report Booklet).
const templates = await get('admin', '/report-templates');
const subjectByName = new Map(subjects.map((s) => [s.name.toLowerCase(), s]));
const coursesOf = (cls) =>
  (templates.find((t) => t.key === cls.level.reportTemplate)?.courses ?? []).map((c) => ({ ...c, subject: subjectByName.get(c.name.toLowerCase()) })).filter((c) => c.subject);
if (classes.some((c) => !coursesOf(c).length)) throw new Error('Every level needs a report booklet (Academics → Levels). Restart the backend once so it sets them.');

// Each teacher's username, so the script can sign in as the teacher who owns a mark sheet.
const allUsers = await all('admin', '/users');
const username = Object.fromEntries(allUsers.map((u) => [u.id, u.username]));
const byUsername = Object.fromEntries(allUsers.map((u) => [u.username, u]));
const teacherOf = (name) => teachers.find((t) => t.id === byUsername[name].id);

// One class teacher per class, who teaches every lesson of the class's report booklet; "teacher" (the README account) has P4 A.
const classTeacherNames = ['teacher2', 'teacher3', 'teacher4', 'teacher5', 'teacher6', 'teacher7', 'teacher8', 'teacher', 'teacher9', 'teacher10'];
const classTeacher = new Map(classes.map((c, i) => [c.id, teacherOf(classTeacherNames[i % classTeacherNames.length])]));
const teacherFor = (cls) => classTeacher.get(cls.id);
// Marks are verified by the section's administrator; nursery and baby care by the school's Academic Administrator.
const reviewer = (cls) => (cls.level.section === 'LOWER_PRIMARY' ? 'lower.admin' : cls.level.section === 'UPPER_PRIMARY' ? 'upper.admin' : 'academic.admin');

// ---------- 1. class teachers and teacher assignments ----------
for (const c of classes) await request('lower.admin', 'PATCH', `/classes/${c.id}`, { classTeacherId: classTeacher.get(c.id).id, capacity: 30 });
let n = 0;
// Only the Super Admin and the Admin assign teachers: one request gives a teacher a level and all its subjects.
for (const c of classes)
  n += (await post('admin', '/teacher-assignments', { teacherId: teacherFor(c).id, academicYearId: year.id, levelIds: [c.level.id], subjectIds: coursesOf(c).map((x) => x.subject.id) })).created;
done(`Class teachers set for ${classes.length} classes, ${n} teacher assignments`);

// ---------- marks and report cards (sections 6 and 7 below) ----------
// What each class shows, so every step of the workflow can be tried:
const PLAN = {
  'Baby Care': 'APPROVED', // appreciations (Excellent, Très bien…)
  'Nursery 1': 'APPROVED',
  'Nursery 2': 'DRAFTS', // teachers are still entering
  'Nursery 3': 'APPROVED', // points, marked once a term
  P1: 'WAITING', // generated and submitted: the Head Teacher has to decide
  P2: 'APPROVED',
  P3: 'EXAMS_SUBMITTED', // mid-term verified, exams wait for the Lower Primary administrator
  P4: 'SENT', // approved and sent to the parents
  P5: 'READY', // all marks verified: the Academic Administrator can generate
  P6: 'IN_PROGRESS', // mid-term tests partly verified, one returned; no exam yet
};
async function marksAndReports(students) {
  const count = { DRAFT: 0, SUBMITTED: 0, VERIFIED: 0, REJECTED: 0 };
  for (const c of classes) {
    const plan = PLAN[c.level.name] ?? 'APPROVED';
    const teacher = username[teacherFor(c).id];
    const who = reviewer(c);
    for (const [j, course] of coursesOf(c).entries()) {
      const sittings = course.kind === 'MT_EXAM' ? [['MIDTERM', course.mt], ['EXAM', course.exam]] : [['EXAM', course.kind === 'POINTS' ? course.max : 4]];
      for (const [assessment, max] of sittings) {
        const state =
          plan === 'DRAFTS' ? 'DRAFT'
          : plan === 'EXAMS_SUBMITTED' ? (assessment === 'MIDTERM' ? 'VERIFIED' : 'SUBMITTED')
          : plan === 'IN_PROGRESS' ? (assessment === 'MIDTERM' ? ['VERIFIED', 'VERIFIED', 'SUBMITTED', 'REJECTED'][j % 4] : 'NONE')
          : 'VERIFIED';
        if (state === 'NONE') continue;
        const made = await postOnce(teacher, '/marks/sheets', { classId: c.id, subjectId: course.subject.id, termId: term.id, assessment });
        if (!made) continue;
        const marks = students.get(c.id).map((s) => {
          const level = Math.max(0, Math.min(1, s.ability + (rnd() - 0.5) * 0.3));
          const score = course.kind === 'APPRECIATION' ? 1 + Math.round(level * 3) : Math.round(max * level);
          return { studentId: s.id, score, remark: course.kind !== 'APPRECIATION' && score < max * 0.5 ? 'Needs extra support' : '' };
        });
        await request(teacher, 'PUT', `/marks/sheets/${made.id}/marks`, { marks });
        if (state !== 'DRAFT') await post(teacher, `/marks/sheets/${made.id}/submit`);
        if (state === 'VERIFIED') await post(who, `/marks/sheets/${made.id}/review`, { decision: 'VERIFY' });
        if (state === 'REJECTED') await post(who, `/marks/sheets/${made.id}/review`, { decision: 'REJECT', note: 'Two pupils have no mark. Please complete and send again.' });
        count[state]++;
      }
    }
  }
  done(`Mark sheets: ${count.VERIFIED} verified, ${count.SUBMITTED} waiting for review, ${count.REJECTED} returned to the teacher, ${count.DRAFT} drafts`);

  // The school's Academic Administrator generates, the Head Teacher approves, then the cards go to the parents.
  const made = [];
  for (const c of classes) {
    const plan = PLAN[c.level.name] ?? 'APPROVED';
    if (!['APPROVED', 'WAITING', 'SENT'].includes(plan)) continue;
    const batch = await post('academic.admin', '/report-cards/generate', { classId: c.id, termId: term.id }).catch((e) => (console.log(`   (no report cards for ${c.name}: ${e.message.split(': ').pop()})`), null));
    if (!batch) continue;
    await post('academic.admin', `/report-cards/${batch.id}/submit`);
    if (plan !== 'WAITING') await post('headteacher', `/report-cards/${batch.id}/decision`, { decision: 'APPROVE', note: 'Well done.' });
    if (plan === 'SENT') await post('academic.admin', `/report-cards/${batch.id}/send`);
    made.push(`${c.name} ${plan === 'WAITING' ? 'waiting for the Head Teacher' : plan === 'SENT' ? 'approved and sent to parents' : 'approved'}`);
  }
  done(`Report cards: ${made.join(', ')}`);
}

if (MARKS_ONLY) {
  // Uses the pupils already in the classes; each gets a level of ability for the marks.
  const students = new Map();
  for (const c of classes) students.set(c.id, (await all('admin', `/students?classId=${c.id}&status=ACTIVE`)).map((s) => ({ ...s, ability: 0.42 + rnd() * 0.5 })));
  await marksAndReports(students);
  console.log('\nMarks and report cards are ready. P5 is ready to generate (academic.admin), P1 waits for the Head Teacher (headteacher).');
  await new Promise((r) => setTimeout(r, 200));
  process.exit(0);
}

// ---------- 2. timetable: six lessons a day, going round the lessons of the class ----------
const PERIODS = [['08:00', '08:40'], ['08:40', '09:20'], ['09:20', '10:00'], ['10:20', '11:00'], ['11:00', '11:40'], ['11:40', '12:20']];
n = 0;
for (const c of classes) {
  const lessons = coursesOf(c);
  let k = 0;
  for (let day = 1; day <= 5; day++)
    for (const [startTime, endTime] of PERIODS) {
      const sub = lessons[k++ % lessons.length].subject;
      await post('lower.admin', '/timetable', { classId: c.id, subjectId: sub.id, teacherId: teacherFor(c).id, dayOfWeek: day, startTime, endTime, room: c.name });
      n++;
    }
}
done(`${n} timetable lessons`);

// ---------- 3. students with their parents ----------
const AGE = { 'Baby Care': 2, 'Nursery 1': 3, 'Nursery 2': 4, 'Nursery 3': 5, P1: 6, P2: 7, P3: 8, P4: 9, P5: 10, P6: 11 };
const students = new Map(classes.map((c) => [c.id, []]));
const startYear = Number(year.name.slice(0, 4));
for (const c of classes) {
  for (let i = 0; i < 8; i++) {
    const girl = i % 2 === 0;
    const lastName = pickOne(LAST);
    const born = startYear - (AGE[c.level.name] ?? 8);
    const [province, district, sector, cell, village] = pickOne(PLACES);
    const fatherName = `${pickOne(LAST)} ${pickOne(MEN)}`;
    const motherName = `${pickOne(LAST)} ${pickOne(WOMEN)}`;
    const withGuardian = i === 7;
    const rep = withGuardian ? 'GUARDIAN' : i % 3 === 0 ? 'MOTHER' : 'FATHER';
    const guardianName = `${pickOne(LAST)} ${pickOne(WOMEN)}`;
    const fromOtherSchool = c.level.name.startsWith('P') && i % 4 === 1;
    const s = await post('admin', '/students', {
      firstName: pickOne(girl ? GIRLS : BOYS),
      lastName,
      gender: girl ? 'F' : 'M',
      dateOfBirth: `${born}-${String(between(1, 12)).padStart(2, '0')}-${String(between(1, 28)).padStart(2, '0')}`,
      nationality: i === 5 ? 'Burundian' : 'Rwandan',
      classId: c.id,
      registrationDate: `${startYear}-08-${String(between(10, 28)).padStart(2, '0')}`,
      disability: i === 6 ? 'Wears glasses' : 'None',
      province,
      district,
      sector,
      cell,
      village,
      address: `${village}, ${cell}`,
      previousSchool: fromOtherSchool ? 'GS Kabuga Catholique' : '',
      previousSchoolSdmsCode: fromOtherSchool ? '110712' : '',
      previousSchoolProvince: fromOtherSchool ? 'Kigali City' : '',
      previousSchoolDistrict: fromOtherSchool ? 'Gasabo' : '',
      previousSchoolSector: fromOtherSchool ? 'Rusororo' : '',
      personality: pickOne(['Shy', 'Dynamic', 'Sociable', 'Slow', 'Adapts quickly']),
      chronicIllness: i === 3 ? 'Asthma' : '',
      diet: i === 4 ? 'No pork' : '',
      insurance: pickOne(['RSSB', 'MMI', 'Mutuelle de santé', 'Radiant']),
      legalRepresentative: rep,
      legalRepresentativeName: rep === 'FATHER' ? fatherName : rep === 'MOTHER' ? motherName : guardianName,
      preparedBy: 'Test Secretary',
      father: withGuardian ? { fullName: '' } : { fullName: fatherName, nationalId: nationalId(between(1975, 1992), true), phone: phone(), email: i === 0 ? `parent.${c.name.replace(/\W/g, '').toLowerCase()}@example.com` : '' },
      mother: { fullName: motherName, nationalId: nationalId(between(1978, 1995), false), phone: phone(), email: '' },
      guardian: withGuardian ? { fullName: guardianName, relationship: 'Aunt', nationalId: nationalId(between(1970, 1990), false), phone: phone(), email: '' } : { fullName: '' },
    });
    // How strong the pupil is at school; used for the marks below.
    students.get(c.id).push({ ...s, ability: 0.42 + rnd() * 0.5 });
  }
}
done(`${classes.length * 8} students registered, with their parents and guardians`);

// ---------- 4. applications from the website ----------
const APPLICANTS = [
  ['Kellia', 'Umwali', 'F', 'Nursery 1', 'Mother', 'Hello, we would like a place for our daughter from January.'],
  ['Ethan', 'Mugabo', 'M', 'P1', 'Father', 'He finished nursery at another school.'],
  ['Briella', 'Ineza', 'F', 'Baby Care', 'Mother', ''],
  ['Arsene', 'Ntwali', 'M', 'P4', 'Uncle', 'We are moving to Kabuga in December.'],
  ['Lina', 'Gikundiro', 'F', 'Nursery 2', 'Father', 'Is transport available from Masaka?'],
  ['Joshua', 'Hirwa', 'M', 'P2', 'Mother', ''],
  ['Daniella', 'Akaliza', 'F', 'P3', 'Father', 'Please call after 5 pm.'],
  ['Brian', 'Shimwa', 'M', 'Nursery 3', 'Mother', ''],
];
const apps = [];
for (const [childFirstName, childLastName, gender, levelApplied, relationship, message] of APPLICANTS) {
  const born = startYear - (AGE[levelApplied] ?? 6);
  const guardianName = `${childLastName} ${pickOne(relationship === 'Mother' ? WOMEN : MEN)}`;
  apps.push(
    await post(null, '/applications', { childFirstName, childLastName, gender, dateOfBirth: `${born}-0${between(1, 9)}-1${between(0, 9)}`, nationality: 'Rwandan', levelApplied, guardianName, relationship, guardianPhone: phone(), guardianEmail: '', address: 'Kabuga, Rusororo', message }),
  );
}
const classOfLevel = (level) => classes.find((c) => c.level.name === level);
for (const i of [0, 1]) {
  const cls = classOfLevel(APPLICANTS[i][3]);
  const app = await post('admin', `/applications/${apps[i].id}/decision`, { status: 'APPROVED', classId: cls.id, note: 'Documents checked, place confirmed.' });
  students.get(cls.id).push({ id: app.studentId, ability: 0.6 });
}
await post('admin', `/applications/${apps[2].id}/decision`, { status: 'FOLLOW_UP', note: 'Asked the parent to bring the birth certificate.' });
await post('admin', `/applications/${apps[3].id}/decision`, { status: 'FOLLOW_UP', note: 'Waiting for the previous school report.' });
await post('admin', `/applications/${apps[4].id}/decision`, { status: 'REJECTED', note: 'Nursery 2 is full for this year.' });
done(`${apps.length} applications: 2 approved (and registered), 2 to follow up, 1 rejected, 3 new`);

// ---------- 5. fees charged for the term, then payments ----------
const fees = await all('accountant', '/fee-structures');
n = 0;
for (const c of classes) {
  const mine = fees.filter((f) => !f.section || f.section.split(',').map((x) => x.trim()).includes(c.level.name));
  n += (await post('accountant', '/finance/charges/bulk', { feeStructureIds: mine.map((f) => f.id), classId: c.id, termId: term.id, dueDate: addDays(term.startDate, 29) })).charged;
}
done(`${n} charges (every fee of the payment structure, for ${term.name})`);

const ACCOUNTS = ['BK 000460775745618', 'Equity Bank 4026201077536', 'Goshen Finance 673100764235'];
const termDay = () => addDays(term.startDate, between(0, Math.max(1, Math.round((new Date(today) - new Date(term.startDate)) / 86400_000) - 1)));
const pay = (studentId, amount, method, note = '') =>
  post('accountant', '/finance/payments', {
    studentId,
    amount,
    method,
    paidOn: termDay(),
    reference: method === 'BANK' ? `SLIP-${between(100000, 999999)}` : method === 'MOBILE_MONEY' ? `MOMO-${between(10000000, 99999999)}` : '',
    account: method === 'BANK' ? pickOne(ACCOUNTS) : '',
    note,
  });
n = 0;
let k = 0;
let lastPayment;
for (const list of students.values())
  for (const s of list) {
    const { charged } = await get('accountant', `/finance/students/${s.id}/ledger`);
    const round = (v) => Math.round(v / 1000) * 1000;
    const plan = [[[1, 'BANK']], [[0.5, 'BANK'], [0.5, 'MOBILE_MONEY']], [[0.6, 'CASH']], [[0.3, 'BANK']], []][k++ % 5];
    for (const [share, method] of plan) {
      lastPayment = await pay(s.id, round(charged * share), method, share < 1 ? 'Instalment' : '');
      n++;
    }
  }
const wrong = await pay([...students.values()][0][0].id, 5000, 'CASH', 'Entered twice by mistake');
await post('accountant', `/finance/payments/${wrong.id}/void`, { reason: 'Recorded twice' });
done(`${n} payments (paid in full, in instalments, partly paid, unpaid) and 1 voided receipt, last ${lastPayment.receiptNo}`);

const EXPENSES = [
  ['Salaries', 'Teachers and staff salaries – September', 6400000, 29, 'Staff payroll'],
  ['Salaries', 'Teachers and staff salaries – October', 6400000, 59, 'Staff payroll'],
  ['Salaries', 'Teachers and staff salaries – November', 6400000, 89, 'Staff payroll'],
  ['Utilities', 'Electricity (cash power)', 180000, 12, 'REG'],
  ['Utilities', 'Water bill', 95000, 40, 'WASAC'],
  ['Utilities', 'Internet subscription', 120000, 35, 'Liquid Telecom'],
  ['Supplies', 'Chalk, markers and exercise books', 240000, 6, 'Librairie Ikirezi'],
  ['Supplies', 'Cleaning materials', 85000, 48, 'Kabuga market'],
  ['Maintenance', 'Repair of classroom desks', 310000, 22, 'Atelier Twizerane'],
  ['Maintenance', 'Painting of the nursery block', 450000, 70, 'Kigali Paints Ltd'],
  ['Transport', 'Fuel for the school bus', 380000, 30, 'SP Kabuga'],
  ['Transport', 'School bus service and tyres', 520000, 64, 'Garage Bon Service'],
  ['Food', 'Rice, beans and maize flour', 1250000, 8, 'Kabuga wholesalers'],
  ['Food', 'Milk and bread for breakfast', 640000, 45, 'Inyange Industries'],
  ['Events', 'Sports day prizes and refreshments', 210000, 75, 'Various'],
  ['Other', 'Bank charges', 18000, 60, 'Bank of Kigali'],
];
for (const [category, description, amount, day, payee] of EXPENSES) {
  const date = addDays(term.startDate, day);
  await post('accountant', '/expenses', { category, description, amount, date: date > today ? today : date, payee });
}
const BUDGETS = [['Salaries', 60000000], ['Utilities', 4500000], ['Supplies', 3000000], ['Maintenance', 5000000], ['Transport', 9000000], ['Food', 18000000], ['Events', 2000000], ['Other', 1500000]];
n = 0;
for (const [category, plannedAmount] of BUDGETS) if (await postOnce('accountant', '/budgets', { category, plannedAmount, note: `Planned for ${year.name}`, academicYearId: year.id })) n++;
done(`${EXPENSES.length} expenses and ${n} budget lines`);

// ---------- 6 and 7. marks at every stage of the workflow, then report cards ----------
await marksAndReports(students);

// ---------- 8. attendance ----------
const NOTES = { ABSENT: ['Sick', 'No reason given', 'Family reason'], LATE: ['Arrived at 8:20', 'Bus was late'], EXCUSED: ['Medical appointment', 'Parent called'] };
const status = (options) => {
  const r = rnd();
  let sum = 0;
  for (const [value, share] of options) if (r < (sum += share)) return value;
  return 'PRESENT';
};
n = 0;
for (const date of schoolDays(10))
  for (const c of classes)
    for (const [lesson, sub] of coursesOf(c).slice(0, 2).map((x, i) => [i + 1, x.subject])) {
      const rows = students.get(c.id).map((s) => {
        const st = status([['ABSENT', 0.06], ['LATE', 0.04], ['EXCUSED', 0.02]]);
        return { studentId: s.id, status: st, note: st === 'PRESENT' ? '' : pickOne(NOTES[st]) };
      });
      await post(username[teacherFor(c).id], '/attendance/lesson', { classId: c.id, subjectId: sub.id, date, lesson, rows });
      n += rows.length;
    }
done(`${n} student attendance records over the last 10 school days`);
n = 0;
for (const date of schoolDays(15)) {
  const rows = teachers.map((t) => {
    const st = status([['ABSENT', 0.04], ['LATE', 0.05], ['PERMISSION', 0.03]]);
    return { teacherId: t.id, status: st, note: st === 'PERMISSION' ? 'Approved leave' : st === 'ABSENT' ? 'Did not report' : '' };
  });
  await post('admin', '/teacher-attendance/day', { date, rows });
  n += rows.length;
}
done(`${n} teacher attendance records over the last 15 school days`);

// ---------- 9. staff files ----------
const POSITION = { SUPER_ADMIN: 'IT Officer', ADMIN: 'Administrator', DIRECTOR: 'School Director', HEAD_TEACHER: 'Head Teacher', ACADEMIC_ADMIN_LOWER: 'Dean of Studies (Lower Primary)', ACADEMIC_ADMIN_UPPER: 'Dean of Studies (Upper Primary)', TEACHER: 'Teacher', ACCOUNTANT: 'Accountant', SECRETARY: 'Secretary', OTHER_STAFF: 'Librarian' };
const SUPPORT = [['Nyirahabimana Odette', 'Cook', 'Kitchen'], ['Sibomana Jean', 'Security Guard', 'Support'], ['Mukandori Vestine', 'Cleaner', 'Support'], ['Kamanzi Eric', 'Bus Driver', 'Transport'], ['Uwera Josephine', 'Nurse', 'Health']];
n = 0;
const staffRow = (i, fullName, position, department, extra = {}) =>
  postOnce('admin', '/staff', { staffNo: `STF-${String(i + 1).padStart(3, '0')}`, fullName, position, department, phone: phone(), hireDate: `${between(2015, 2025)}-0${between(1, 9)}-01`, contractType: pickOne(['PERMANENT', 'PERMANENT', 'FIXED_TERM']), status: 'ACTIVE', ...extra });
for (const [i, u] of allUsers.entries()) if (await staffRow(i, u.fullName, POSITION[u.role.key] ?? 'Staff', u.department || 'Administration', { email: u.email, userId: u.id })) n++;
for (const [i, [fullName, position, department]] of SUPPORT.entries())
  if (await staffRow(allUsers.length + i, fullName, position, department, i === 4 ? { contractType: 'PART_TIME' } : i === 2 ? { status: 'ON_LEAVE' } : {})) n++;
done(`${n} staff files`);

// ---------- 10. notices, tasks, calendar ----------
const NOTICES = [
  ['End of term exams', 'Exams start on Monday. Teachers hand in their exam papers to the Dean of Studies before Friday.', 'TEACHERS', 'PUBLISHED'],
  ['Staff meeting', 'All staff meet in the hall on Friday at 3:00 pm to prepare the closing of the term.', 'ALL STAFF', 'PUBLISHED'],
  ['Marks deadline', 'All mark sheets must be submitted in the MIS three days after each exam.', 'TEACHERS', 'PUBLISHED'],
  ['Fee reminders', 'Please send reminders to the parents with a balance before report cards are given out.', 'FINANCE', 'PUBLISHED'],
  ['New registration form', 'From this year every new pupil is registered with the SDMS form. Old forms are no longer accepted.', 'ADMINISTRATION', 'PUBLISHED'],
  ['Christmas party', 'Draft programme for the pupils’ Christmas party. To be confirmed by the Director.', 'ALL STAFF', 'DRAFT'],
  ['Start of the school year', 'Welcome back. Classes start on the first Monday of September.', 'ALL STAFF', 'ARCHIVED'],
];
for (const [title, body, audience, st] of NOTICES) await post('admin', '/notices-admin', { title, body, audience, status: st });
const TASKS = [
  ['Prepare the Term 1 report cards', 'Generate and check the report cards of every lower primary class.', 'lower.admin', 5, 'IN_PROGRESS', 'HIGH'],
  ['Prepare the Term 1 report cards (upper primary)', 'Generate and check P4, P5 and P6.', 'upper.admin', 5, 'PENDING', 'HIGH'],
  ['Enter the P4 exam marks', 'All six subjects.', 'teacher', 3, 'IN_PROGRESS', 'NORMAL'],
  ['Call parents with unpaid school fees', 'Use the balances list in Finance.', 'accountant', 4, 'PENDING', 'HIGH'],
  ['Update the pupils’ files', 'Add the missing birth certificates.', 'secretary', 10, 'PENDING', 'NORMAL'],
  ['Order chalk and markers for Term 2', '', 'staff', 20, 'PENDING', 'LOW'],
  ['Publish the holiday notice on the website', '', 'admin', -2, 'COMPLETED', 'NORMAL'],
  ['Check the first aid kits', 'One per block.', 'staff', -6, 'COMPLETED', 'LOW'],
  ['Review the timetable for Term 2', '', 'headteacher', 14, 'PENDING', 'NORMAL'],
];
for (const [title, description, user, days, st, priority] of TASKS) await post('admin', '/tasks', { title, description, assignedToId: byUsername[user]?.id, dueDate: addDays(today, days), status: st, priority });
const at = (days, time) => new Date(`${addDays(today, days)}T${time}:00+02:00`).toISOString();
const EVENTS = [
  ['End of term exams', 'All classes.', 'EXAM', 2, '08:00', 6, '12:30', 'Classrooms'],
  ['Staff meeting', 'Closing of Term 1.', 'MEETING', 6, '15:00', 6, '16:30', 'School hall'],
  ['Parents’ meeting and report cards', 'Parents collect the report cards from the class teachers.', 'MEETING', 7, '09:00', 7, '12:00', 'School hall'],
  ['Christmas party', 'Songs, dances and gifts for the pupils.', 'EVENT', 7, '14:00', 7, '16:00', 'Playground'],
  ['Christmas holidays', 'The school is closed.', 'HOLIDAY', 9, '00:00', 23, '23:59', ''],
  ['Start of Term 2', 'Classes start at 7:30 am.', 'EVENT', 24, '07:30', null, null, 'School'],
  ['Deadline for Term 2 school fees', '', 'REMINDER', 38, '17:00', null, null, 'Accounts office'],
  ['Heroes’ Day', 'Public holiday.', 'HOLIDAY', 51, '00:00', 51, '23:59', ''],
  ['Sports day', 'Inter-class games.', 'EVENT', -20, '08:00', -20, '13:00', 'Playground'],
  ['Mid-term tests', '', 'EXAM', -45, '08:00', -41, '12:00', 'Classrooms'],
];
for (const [title, description, type, d1, t1, d2, t2, location] of EVENTS) await post('admin', '/calendar', { title, description, type, startsAt: at(d1, t1), endsAt: d2 == null ? null : at(d2, t2), location });
done(`${NOTICES.length} notices, ${TASKS.length} tasks, ${EVENTS.length} calendar events`);

// ---------- 11. messages to parents ----------
const p4 = classOfLevel('P4') ?? classes[0];
const sample = students.get(p4.id);
const MESSAGES = [
  [sample[0].id, 'ACADEMIC', 'Good progress in Mathematics', 'Your child did very well in the mid-term test. Congratulations.'],
  [sample[1].id, 'ATTENDANCE', 'Absent on Monday', 'Your child was absent on Monday. Please let the class teacher know the reason.'],
  [sample[2].id, 'FINANCE', 'School fees balance', 'This is a reminder that part of the school fees for this term is still unpaid.'],
  [sample[3].id, 'GENERAL', 'School uniform', 'Please make sure your child comes in full uniform every day.'],
];
n = 0;
for (const [studentId, topic, subj, body] of MESSAGES) n += (await post('admin', '/messages', { type: 'INDIVIDUAL', studentId, topic, subject: subj, body })).recorded;
n += (await post('admin', '/messages', { type: 'ANNOUNCEMENT', classId: p4.id, topic: 'ACADEMIC', subject: `${p4.name}: exam timetable`, body: 'The end of term exams start on Monday. Pupils must arrive before 7:30 am.' })).recorded;
n += (await post('admin', '/messages', { type: 'ANNOUNCEMENT', topic: 'GENERAL', subject: 'Parents’ meeting', body: 'All parents are invited to the school on the last day of term to collect the report cards.' })).recorded;
done(`${n} messages to parents (4 individual, 1 to a class, 1 to the whole school)`);

// ---------- 12. documents ----------
const upload = async (user, name, text, fields) => {
  const form = new FormData();
  form.append('file', new Blob([text], { type: name.endsWith('.csv') ? 'text/csv' : 'text/plain' }), name);
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return post(user, '/documents', form).then(() => 1).catch((e) => (console.log(`   (document "${name}" skipped: ${e.message.split(': ').pop()})`), 0));
};
const staff = await all('admin', '/staff');
n = 0;
n += await upload('admin', 'school-rules.txt', 'TEST DOCUMENT\n\nSchool rules\n1. Pupils arrive before 7:30 am.\n2. Full uniform every day.\n3. Respect for teachers and classmates.\n', { title: 'School rules', category: 'POLICY' });
n += await upload('admin', 'term-dates.txt', `TEST DOCUMENT\n\nTerm dates ${year.name}\nTerm 1: 1 September – 20 December\nTerm 2: 5 January – 3 April\nTerm 3: 20 April – 31 July\n`, { title: `Term dates ${year.name}`, category: 'ADMINISTRATION' });
n += await upload('admin', 'exam-timetable.csv', 'Day,Morning,Afternoon\nMonday,Mathematics,Kinyarwanda\nTuesday,English,French\nWednesday,Science,Social Studies\n', { title: 'End of term exam timetable', category: 'ACADEMIC' });
n += await upload('admin', 'staff-meeting-minutes.txt', 'TEST DOCUMENT\n\nMinutes of the staff meeting\n- Exam preparation\n- Marks deadline\n- Christmas party\n', { title: 'Staff meeting minutes', category: 'GENERAL' });
n += await upload('admin', 'birth-certificate.txt', 'TEST DOCUMENT – stands in for a scanned birth certificate.\n', { title: 'Birth certificate', category: 'BIRTH_CERTIFICATE', ownerType: 'STUDENT', ownerId: sample[0].id });
n += await upload('admin', 'previous-report.txt', 'TEST DOCUMENT – stands in for the report of the previous school.\n', { title: 'Report from previous school', category: 'PREVIOUS_REPORT', ownerType: 'STUDENT', ownerId: sample[1].id });
n += await upload('admin', 'contract.txt', 'TEST DOCUMENT – stands in for a signed work contract.\n', { title: 'Work contract', category: 'STAFF', ownerType: 'STAFF', ownerId: staff[0]?.id ?? '' });
n += await upload('accountant', 'bank-slip.txt', 'TEST DOCUMENT – stands in for a scanned bank slip.\n', { title: 'Bank slip – school fees', category: 'FINANCE', ownerType: 'FINANCE' });
done(`${n} documents (general, pupil, staff and finance)`);

// ---------- 13. website content, left as drafts ----------
const CMS = [
  ['ANNOUNCEMENT', 'End of term exams', 'Exams for all classes start next week.', '', 'Monday', 'At 8:00 am'],
  ['ANNOUNCEMENT', 'Parents’ meeting', 'All parents are invited to collect the report cards.', '', 'Last day of term', 'At 9:00 am'],
  ['ANNOUNCEMENT', 'Registration for Term 2 is open', 'New pupils are welcome from Baby Care to P6.', '', '', ''],
  ['NEWS', 'Our pupils shine at the district reading competition', 'Three pupils of P5 reached the final.', 'The competition brought together twelve schools of the district. Our pupils read in Kinyarwanda, English and French.', '', ''],
  ['NEWS', 'A new computer room', 'Twenty computers for the primary classes.', 'ICT lessons now take place in the new computer room, with one computer for every two pupils.', '', ''],
  ['NEWS', 'Sports day', 'A day of games for all classes.', 'Pupils, teachers and parents took part in races, football and traditional dances.', '', ''],
  ['EVENT', 'Christmas party', 'Songs, dances and gifts.', '', 'Last week of term', 'At 2:00 pm'],
  ['EVENT', 'Graduation of Nursery 3', 'Our oldest nursery pupils move on to primary.', '', 'July', 'At 10:00 am'],
  ['LEADERSHIP', 'Test Head Teacher', 'Head Teacher', 'Leads teaching and learning in the school.', '', ''],
  ['LEADERSHIP', 'Test Director', 'School Director', 'Founder and director of the school.', '', ''],
];
// Only the Super Admin manages the website. Give its sign-in to add these: SUPER_ADMIN_LOGIN=email:password npm run seed:test
const [superUser, superPassword] = (process.env.SUPER_ADMIN_LOGIN ?? '').split(/:(.*)/);
if (superUser && superPassword) {
  const session = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: superUser, password: superPassword }) });
  const cookie = (session.headers.get('set-cookie') ?? '').split(';')[0];
  for (const [i, [type, title, summary, body, dateLabel, timeLabel]] of CMS.entries())
    await fetch(`${API}/cms`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ type, title, summary, body, dateLabel, timeLabel, language: 'en', status: 'DRAFT', sortOrder: 50 + i }) });
  done(`${CMS.length} website items (notices, news, events, staff), saved as drafts`);
} else done('Website items skipped: only the Super Admin can add them (set SUPER_ADMIN_LOGIN=email:password to include them)');

// ---------- 14. a few pupils who are not active any more ----------
const p2 = students.get((classOfLevel('P2') ?? classes[0]).id);
await request('admin', 'PATCH', `/students/${p2[6].id}`, { status: 'SUSPENDED', notes: 'Suspended for one week (test data).' });
await request('admin', 'PATCH', `/students/${p2[7].id}`, { status: 'LEFT', notes: 'Moved to another district (test data).' });
done('1 suspended pupil and 1 pupil who left (P2)');

console.log('\nThe test data is ready. Sign in with the accounts of the README (password Test@12345).');
console.log('To try the report cards: P5 is ready to generate (academic.admin), P1 waits for the Head Teacher (headteacher), P4 was sent to the parents.');
