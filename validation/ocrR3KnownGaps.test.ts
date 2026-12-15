import { expect, it } from "vitest";
import { reconstructPartialItems } from "../src/domain/ocrPartialReview";
import type { PositionedLine, PositionedWord } from "../src/domain/ocrLayout";
const row = (texts: [string, string, string], y: number): PositionedLine => {
  const wordBoxes: PositionedWord[] = texts.map((text, i) => ({text, x0: [0,110,200][i]!, x1: [70,140,240][i]!, y0:y-8,y1:y+8}));
  return {text: texts.join(" "), x0:0,x1:245,y,h:16,source:"original",kind:"engine",wordBoxes};
};
function measure(input: PositionedLine[], truth: string[]) {
 const actual = reconstructPartialItems(input).map(x => x.description.values[0]!);
 return {actual, falseProposals: actual.filter(x => !truth.includes(x)), omissions: truth.filter(x => !actual.includes(x))};
}
it("exploratory red control: numeric secondary table after original table", () => {
 const result=measure([row(["Description","Qty","Price"],20),row(["Bolt","2","3"],60),row(["Repair","5","50"],160)],["Bolt"]);
 console.log("numeric-secondary",JSON.stringify(result));
 expect(result.falseProposals).toEqual([]);
});
it("exploratory red control: contiguous headerless numeric secondary table", () => {
 const result=measure([row(["Description","Qty","Price"],20),row(["Bolt","2","3"],60),row(["Repair","5","50"],100)],["Bolt"]);
 console.log("contiguous-numeric-secondary",JSON.stringify(result));
 expect(result.falseProposals).toEqual([]);
});
it("exploratory red control: widely separated valid items", () => {
 const result=measure([row(["Description","Qty","Price"],20),row(["Bolt","2","3"],60),row(["Nut","5","50"],160)],["Bolt","Nut"]);
 console.log("widely-separated-valid",JSON.stringify(result));
 expect(result.omissions).toEqual([]);
});
it("exploratory red control: alphabetic unreadable cell between item rows", () => {
 const result=measure([row(["Description","Qty","Price"],20),row(["Bolt","2","3"],60),row(["Cable","unknown","4"],100),row(["Nut","2","3"],140)],["Bolt","Cable","Nut"]);
 console.log("alphabetic-unreadable",JSON.stringify(result));
 expect(result.omissions).toEqual([]);
});
