// One place per provider per round. Reserve the first of twelve for native FI.
export function virgoChoices<T extends string>(catalogs: { id: T; models: string[] }[]) {
  const groups = catalogs.map(({ id, models }) => ({ id, models: [...new Set(models)] }));
  const choices: { id: T; model: string }[] = [];
  for (let round = 0; round < 11; round++) {
    for (const group of groups) {
      const model = group.models[round];
      if (model) choices.push({ id: group.id, model });
      if (choices.length === 11) return choices;
    }
  }
  return choices;
}
