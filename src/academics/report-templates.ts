/**
 * The school's report booklets 2026-2027, one per group of classes.
 * Lessons and maximum marks are copied from the printed booklets:
 * the maxima below are for ONE term; the annual report is three times that.
 */

export interface TemplateCourse {
  /** Also the name of the subject in the MIS. */
  name: string;
  /** Heading the course sits under on the report (CALCUL, FRANCAIS, ENGLISH). */
  group?: string;
  /** Maximum of the mid-term test and of the exam, for courses marked twice a term. */
  mt?: number;
  exam?: number;
  /** Maximum for courses marked once a term with points. */
  max?: number;
  /** Listed under the totals and marked with an appreciation; not counted in the total. */
  extra?: boolean;
}

export interface ReportTemplate {
  key: string;
  title: string;
  /** Level names that use this booklet when a level has none chosen yet. */
  levels: string[];
  language: 'fr' | 'en';
  courses: TemplateCourse[];
}

export type CourseKind = 'MT_EXAM' | 'POINTS' | 'APPRECIATION';
export const courseKind = (c: TemplateCourse): CourseKind => (c.mt != null ? 'MT_EXAM' : c.max != null ? 'POINTS' : 'APPRECIATION');

/** Appreciations are stored as 4 (best) to 1. */
export const APPRECIATION_MAX = 4;
export const APPRECIATIONS: Record<'fr' | 'en', string[]> = {
  fr: ['Passable', 'Bien', 'Très bien', 'Excellent'],
  en: ['Fair', 'Good', 'Very good', 'Excellent'],
};

const appreciation = (names: string[], extra = false): TemplateCourse[] => names.map((name) => ({ name, ...(extra ? { extra } : {}) }));
const twice = (group: string, rows: [string, number][]): TemplateCourse[] => rows.map(([name, n]) => ({ name, group, mt: n, exam: n }));

const CALCUL: [string, number][] = [
  ['Calcul mental', 10],
  ['Numération et opération + problèmes', 50],
  ['Formes géométriques + problème', 20],
  ['Mesures + problèmes', 20],
];
const FRANCAIS = ['Expression orale, lecture, récitation, écriture', 'Grammaire & conjugaison', 'Orthographe, expression écrite', 'Lecture compréhension & vocabulaire', 'Science & informatique (STE)', 'Étude sociale / religion', 'Kinya (Gusoma no kwandika)'];
const ENGLISH = ['Oral expression, reading, rhymes, songs', 'Grammar & tenses', 'Reading and comprehension & composition and vocabulary', 'MTC', 'SET', 'Social & religious studies'];
const LOWER_EXTRAS = ['Dessin', 'Éducation musicale', 'Éducation physique', 'Kiswahili', 'Chinois', 'Bible', 'Éducation & discipline', 'ICT, Coding and Robotics'];
const lowerPrimary = (francais: number[], english: number[]): TemplateCourse[] => [
  ...twice('CALCUL', CALCUL),
  ...twice('FRANÇAIS', FRANCAIS.map((n, i) => [n, francais[i]])),
  ...twice('ENGLISH', ENGLISH.map((n, i) => [n, english[i]])),
  ...appreciation(LOWER_EXTRAS, true),
];

export const REPORT_TEMPLATES: ReportTemplate[] = [
  {
    key: 'CRECHE',
    title: 'Crèche',
    levels: ['Baby Care', 'Crèche', 'Creche', 'Daycare'],
    language: 'fr',
    courses: appreciation(['Langage', 'Pré-écriture', 'Pré-lecture', 'Pré-calcul', 'Activités sensorielles', 'Activités manuelles', 'Activités d’art plastique', 'Activités physiques']),
  },
  {
    key: 'N1_N2',
    title: 'Nursery 1 and 2',
    levels: ['Nursery 1', 'Nursery 2', 'N1', 'N2'],
    language: 'fr',
    courses: appreciation(['Pré-math', 'Pré-lecture', 'Récitations et chants', 'Connaissance générale', 'Bricolage', 'Anglais', 'Dessin', 'Français', 'Pré-écriture', 'Religion et morale', 'Sport']),
  },
  {
    key: 'N3',
    title: 'Nursery 3',
    levels: ['Nursery 3', 'N3'],
    language: 'fr',
    courses: [
      { name: 'Pré-mathématique', max: 100 },
      { name: 'Pré-écriture', max: 100 },
      { name: 'Pré-lecture', max: 100 },
      { name: 'Français (langage, vocabulaire, expression) & connaissance générale (science)', max: 150 },
      { name: 'English', max: 100 },
      { name: 'Bricolage', max: 50 },
      { name: 'Dessin', max: 50 },
      { name: 'Chants et récitation', max: 50 },
      { name: 'Religion et morale', max: 50 },
      { name: 'Sport', max: 50 },
    ],
  },
  {
    key: 'P1',
    title: 'Primary 1',
    levels: ['P1'],
    language: 'fr',
    courses: lowerPrimary([20, 20, 40, 20, 50, 50, 50], [30, 20, 40, 20, 20, 20]),
  },
  {
    key: 'P2_P3',
    title: 'Primary 2 and 3',
    levels: ['P2', 'P3'],
    language: 'fr',
    courses: lowerPrimary([10, 60, 10, 20, 50, 50, 50], [10, 60, 30, 20, 20, 10]),
  },
  {
    key: 'P4_P6',
    title: 'Primary 4, 5 and 6',
    levels: ['P4', 'P5', 'P6'],
    language: 'en',
    courses: [
      { name: 'Mathematics', mt: 100, exam: 100 },
      { name: 'English', mt: 100, exam: 100 },
      { name: 'Kinyarwanda', mt: 100, exam: 100 },
      { name: 'French', mt: 50, exam: 50 },
      { name: 'Science and ICT', mt: 100, exam: 100 },
      { name: 'Social and Religious Studies', mt: 100, exam: 100 },
      ...appreciation(['Creative Art', 'Physical Education', 'Music and Drama', 'Kiswahili', 'Chinese', 'ICT, Coding and Robotics', 'Bible', 'Education / Discipline'], true),
    ],
  },
];

export const templateOf = (key: string | null | undefined) => REPORT_TEMPLATES.find((t) => t.key === key);
export const templateForLevelName = (name: string) => REPORT_TEMPLATES.find((t) => t.levels.some((l) => l.toLowerCase() === name.trim().toLowerCase()));

/** Maximum score of one assessment of a course; undefined when the course has no such assessment. */
export function assessmentMax(course: TemplateCourse, assessment: string): number | undefined {
  const kind = courseKind(course);
  if (kind === 'MT_EXAM') return assessment === 'MIDTERM' ? course.mt : assessment === 'EXAM' ? course.exam : undefined;
  if (assessment !== 'EXAM') return undefined;
  return kind === 'POINTS' ? course.max : APPRECIATION_MAX;
}

/** Every subject named in a booklet, so they exist to assign and mark. */
export const TEMPLATE_SUBJECTS = [...new Set(REPORT_TEMPLATES.flatMap((t) => t.courses.map((c) => c.name)))];
