export function lexicalTerms(text:string):string[]{
 return text.toLowerCase().match(/[a-z0-9_]+|[\u3400-\u9fff]/g)??[];
}

export function bm25Scores(query:string,documents:{id:string;text:string}[]):Map<string,number>{
 const queryTerms=new Set(lexicalTerms(query)),frequencies=new Map<string,number>();
 const corpus=documents.map(document=>{
  const tokens=lexicalTerms(document.text),counts=new Map<string,number>();
  for(const token of tokens)counts.set(token,(counts.get(token)??0)+1);
  for(const token of counts.keys())frequencies.set(token,(frequencies.get(token)??0)+1);
  return {...document,length:tokens.length,counts};
 });
 const averageLength=corpus.reduce((sum,document)=>sum+document.length,0)/(corpus.length||1),scores=new Map<string,number>();
 for(const document of corpus){
  let score=0;
  for(const term of queryTerms){
   const frequency=document.counts.get(term)??0;
   if(!frequency)continue;
   const documentFrequency=frequencies.get(term)??0;
   const idf=Math.log(1+(corpus.length-documentFrequency+.5)/(documentFrequency+.5));
   score+=idf*frequency*2.2/(frequency+1.2*(.25+.75*document.length/(averageLength||1)));
  }
  scores.set(document.id,score);
 }
 return scores;
}
