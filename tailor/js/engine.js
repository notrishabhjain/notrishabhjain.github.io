// One entry point for the browser app and the Node tests.

import { parseTaxonomy, buildIndex, addUserSkills, addExtended, resolveTag } from './taxonomy.js';
import { analyzeJD } from './jd.js';
import { buildProfileIndex, matchJD } from './match.js';
import { buildResume, resumeText } from './compose.js';
import { scoreResume } from './score.js';
import { weaveOptions } from './weave.js';

export function createEngine({ skillsTxt, profile, rules, userSkills = [], extended = null }) {
  const tax = parseTaxonomy(skillsTxt);
  addUserSkills(tax, userSkills);
  const idx = buildIndex(tax);
  let extCount = 0;
  if (extended) extCount = addExtended(idx, extended);
  const pidx = buildProfileIndex(profile, tax, idx);
  const locked = new Set(profile.achievements.filter(a => a.noWeave).map(a => a.id));
  const topics = new Map(profile.achievements.map(a => [a.id, (a.tags || []).map(t => resolveTag(t, tax, idx)).filter(Boolean)]));
  return {
    tax, idx, pidx, profile, rules, extCount,
    warnings: [...tax.warnings, ...pidx.warnings],
    analyze(text, opts = {}) {
      const jd = analyzeJD(text, { idx, tax, rules, corpus: opts.corpus, ignored: opts.ignored, ext: opts.ext });
      const match = matchJD(jd, pidx, tax, rules, profile, opts.today);
      return { jd, match };
    },
    compose(jd, match, opts = {}) {
      return buildResume({ jd, match, pidx, profile, tax, idx, rules, overrides: opts.overrides, today: opts.today });
    },
    score(jd, match, resume, opts = {}) { return scoreResume({ resume, jd, match, profile, tax, idx, rules, pidx, today: opts.today }); },
    weave(row, jd, resume, woven) { return weaveOptions({ row, resume, jd, tax, idx, rules, woven, locked, topics }); },
    resumeText
  };
}
