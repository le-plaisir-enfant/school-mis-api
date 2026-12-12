export interface ProgramSeed {
  language: string;
  title: string;
  dateLabel: string;
  summary: string;
  body: string;
  details: string;
}

/** The programs built into the public website, copied once into Website/CMS so the Super Admin can edit them. */
export const PROGRAM_SEEDS: ProgramSeed[] = [
  {
    language: 'en',
    title: 'Baby Care',
    dateLabel: 'Ages 1-2',
    summary: 'Consistent daily rhythms that help little ones feel safe.',
    body: '',
    details: [
      'Gentle Routine and Care: Consistent daily rhythms that help little ones feel safe',
      'Emotional Security and Sensory Play: Hands-on sensory activities that build comfort and confidence',
      'Safe and Interactive Space To Play: Supervised child-proofed areas made for exploring and child play',
      'Parent-Child Engagement: Regular updates and activities that keep families involved with the kids.',
    ].join('\n'),
  },
  {
    language: 'en',
    title: 'Nursery School',
    dateLabel: 'Ages 3-5',
    summary: 'Early literacy and numerical skills taught through play.',
    body: '',
    details: [
      'Foundation Phonics and Counting: Early literacy and numeracy skills taught through play',
      'Structured Play and Early Literacy: Guided activities that build focus and general reading and writing skills',
      'Art, Music and Storytelling: Creative expression that nurtures imagination and language',
      'Personal Development Focus: Building confidence, independence, social skills and self-discipline',
    ].join('\n'),
  },
  {
    language: 'en',
    title: 'Primary School',
    dateLabel: 'Grades 1-6',
    summary: 'Core subjects taught to the national curriculum standard.',
    body: 'Our Primary Programs build a strong academic foundation whereby we have core subjects taught to the national curriculum standard with other subjects learned beyond the core classroom subjects.',
    details: [
      'Core Subjects:',
      'Mathematics',
      'Science Elementary Technology (SET)',
      'Social Studies',
      'English',
      'Kinyarwanda',
      'Non-Core Subjects:',
      'Information Communication Technology (ICT)',
      'Sports',
    ].join('\n'),
  },
  {
    language: 'fr',
    title: 'Petite Enfance',
    dateLabel: 'Âges 1-2',
    summary:
      'Des routines quotidiennes qui aident les tout-petits à se sentir en sécurité.',
    body: '',
    details: [
      'Routine douce et soins: Des rythmes quotidiens réguliers qui aident les tout-petits à se sentir en sécurité',
      'Sécurité affective et jeux sensoriels: Des activités sensorielles pratiques qui développent le confort et la confiance',
      'Espace de jeu sûr et interactif: Des espaces surveillés et sécurisés, conçus pour l’exploration et le jeu',
      'Engagement parent-enfant: Des nouvelles régulières et des activités qui impliquent les familles.',
    ].join('\n'),
  },
  {
    language: 'fr',
    title: 'École Maternelle',
    dateLabel: 'Âges 3-5',
    summary:
      'Alphabétisation précoce et compétences numériques enseignées par le jeu.',
    body: '',
    details: [
      'Bases de phonétique et de calcul: Lecture et calcul précoces enseignés par le jeu',
      'Jeu structuré et éveil à la lecture: Des activités guidées qui développent la concentration, la lecture et l’écriture',
      'Art, musique et contes: Une expression créative qui nourrit l’imagination et le langage',
      'Développement personnel: Développer la confiance, l’autonomie, les compétences sociales et l’autodiscipline',
    ].join('\n'),
  },
  {
    language: 'fr',
    title: 'École Primaire',
    dateLabel: '1re-6e année',
    summary: 'Matières fondamentales selon le programme national.',
    body: 'Nos programmes du primaire construisent de solides bases académiques : les matières fondamentales sont enseignées selon le programme national, complétées par d’autres matières au-delà du tronc commun.',
    details: [
      'Matières Fondamentales:',
      'Mathématiques',
      'Sciences et Technologie Élémentaire (SET)',
      'Études Sociales',
      'Anglais',
      'Kinyarwanda',
      'Autres Matières:',
      'Technologies de l’Information et de la Communication (TIC)',
      'Sports',
    ].join('\n'),
  },
];
