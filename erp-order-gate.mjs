// ERP per-order gate. Covered mutation paths share the same durable object;
// direct Notion edits do not pass through this guard.
export class OrderGate {
  constructor(storage){this.storage=storage;this.busy=false;}
  async run({key,signature,execute,reconcile,cacheResult=false}){
    if(this.busy)return {state:'busy'};
    this.busy=true;
    try{
      const closed=await this.storage.get('closed');
      if(closed){
        if(closed.key===key&&closed.signature===signature)return {state:'confirmed',replayed:true,value:closed.value};
        return {state:'closed'};
      }
      const receipt=cacheResult?await this.storage.get('receipt:'+key):null;
      if(receipt){
        if(receipt.signature!==signature)return {state:'conflict'};
        // A crash between recording the receipt and clearing its own pending
        // marker must not block later, unrelated operations on this order.
        const pending=await this.storage.get('pending');
        if(pending?.key===key&&pending.signature===signature)await this.storage.delete('pending');
        return {state:'confirmed',replayed:true,value:receipt.value};
      }
      const prior=await this.storage.get('pending');
      if(prior){
        if(prior.key!==key||prior.signature!==signature)return {state:'pending'};
        // Only an operation-specific reconciler can prove settlement. A source
        // that still looks old does not prove a delayed PATCH cannot arrive.
        let result;
        try{result=typeof reconcile==='function'?await reconcile():null;}catch{return {state:'pending'};}
        // A matching Notion value alone cannot prove the original request
        // settled: it might still arrive later and overwrite a newer change.
        if(result?.state!=='confirmed'||!['operation-settled','safe-terminal-fence'].includes(result.proof))return {state:'pending'};
        if(result.proof==='safe-terminal-fence')await this.storage.put('closed',{key,signature,value:result.value});
        await this.storage.delete('pending');
        return {state:'confirmed',reconciled:true,value:result.value};
      }
      await this.storage.put('pending',{key,signature});
      let result;
      try{result=await execute();}catch{return {state:'pending'};}
      if(result?.state==='confirmed'||result?.state==='rejected-before-write'){
        if(cacheResult&&result.state==='confirmed')await this.storage.put('receipt:'+key,{signature,value:result.value});
        await this.storage.delete('pending');
        return result;
      }
      return {state:'pending'};
    }finally{this.busy=false;}
  }
}
