// Runs beside main.ts while "Replace Ruffle" is on, to have it look for Ruffle's elements: it
// looks through every element of a page for those, so not where no one wants them.
Object.assign(globalThis, { swf2esRuffle: true });
