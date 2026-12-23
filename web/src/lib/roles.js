// Everything the UI says about each role lives here, so adding a role later
// means one entry here plus its rule in the database.
export const ROLES = {
  mafia: {
    name: 'المافيا',
    team: 'mafia',
    goal: 'تفوز إذا صار عدد جماعتكم مساوي للباقين.',
    power: 'كل ليلة تختار ويا جماعتك منو ينقتل.',
  },
  godfather: {
    name: 'العراب',
    team: 'mafia',
    goal: 'تفوز ويا المافيا.',
    power: 'تعرف المافيا وتشوف منو اختاروا يقتلون. المحقق يشوفك بريء، فبعّد الشك عنهم. إذا طلعت المافيا كلها تصير انت القاتل.',
  },
  doctor: {
    name: 'الدكتور',
    team: 'town',
    goal: 'تفوز إذا طلعت المافيا كلها.',
    power: 'كل ليلة تحمي شخص من القتل، حتى نفسك. ما تكدر تحمي نفس الشخص ليلتين ورا بعض.',
  },
  detective: {
    name: 'المحقق',
    team: 'town',
    goal: 'تفوز إذا طلعت المافيا كلها.',
    power: 'كل ليلة تسأل عن شخص وتعرف إذا هو مافيا لو بريء.',
  },
  bettor: {
    name: 'المراهن',
    team: 'neutral',
    goal: 'تربح الرهان إذا المافيا قتلت الشخص اللي راهنت عليه، أو الناس طردوه بالتصويت.',
    power: 'بأول ليلة تختار شخص تراهن عليه. بعدها حاول تخلي الكل يشكّون بيه.',
  },
  jester: {
    name: 'المهرج',
    team: 'neutral',
    goal: 'تفوز إذا الناس طردوك بالتصويت.',
    power: 'ماعندك حركة بالليل. تصرّف بشكل مريب حتى يصوتون عليك.',
  },
  citizen: {
    name: 'مواطن',
    team: 'town',
    goal: 'تفوز إذا طلعت المافيا كلها.',
    power: 'ماعندك قدرة. اكشف المافيا بالكلام والتصويت.',
  },
}

// Roles the host sets a count for (citizens fill the rest unless set by hand).
export const SETTABLE = ['mafia', 'godfather', 'doctor', 'detective', 'bettor', 'jester']
export const MAX_PLAYERS = 10

export const ACTION_PROMPT = {
  kill: 'اختار منو تقتلون الليلة',
  protect: 'اختار منو تحمي الليلة',
  investigate: 'اختار منو تكشف الليلة',
  bet: 'اختار الشخص اللي تراهن عليه',
}

export const ACTION_CONFIRM = {
  kill: 'تقتلون',
  protect: 'تحمي',
  investigate: 'تكشف',
  bet: 'تراهن على',
}

export const ACTION_DONE = {
  kill: 'اخترت',
  protect: 'راح تحمي',
  investigate: 'راح تكشف',
  bet: 'راهنت على',
}

export const teamOf = (role) => ROLES[role]?.team
export const isTeam = (role) => role === 'mafia' || role === 'godfather'

// Arabic-Indic digits for display
export const ar = (n) => Number(n).toLocaleString('ar-IQ')

export const ORDINAL = ['', 'الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'السادسة', 'السابعة', 'الثامنة', 'التاسعة', 'العاشرة']
export const nth = (n) => ORDINAL[n] || ar(n)
