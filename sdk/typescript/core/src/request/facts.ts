/** The classifier receives only explicit public facts and the selected record kind. */
export function routingFacts(facts?: object, selectedRecord?: string) {
  if (!selectedRecord) return facts;
  if (facts && Object.hasOwn(facts, 'selectedRecord')) throw new TypeError('Duplicate routing fact: selectedRecord');
  return { selectedRecord, ...facts };
}
