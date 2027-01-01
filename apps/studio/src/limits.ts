// The runner may revisit a stage. Bound all attempts, including retries.
export const stageLimit=(retries:number,maxCalls:number)=>Math.min(1+retries,maxCalls)
