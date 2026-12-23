// Cloudflare SQLite uses positional bindings, synchronous transactions and
// ArrayBuffer blobs. The same query text runs on Node's DatabaseSync in tests.
function bind(value) {
  if(ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength)
  return value
}
export class DurableDatabase {
  constructor(storage){this.storage=storage;this.sql=storage.sql}
  atomic(fn){return this.storage.transactionSync(fn)}
  exec(sql){this.sql.exec(sql)}
  prepare(query) {
    const names=[]
    const sql=query.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g,(_,name)=>{names.push(name);return '?'})
    const run=args=>{
      if(names.length)args=names.map(name=>args[0][name])
      return this.sql.exec(sql,...args.map(bind))
    }
    return {
      all:(...args)=>run(args).toArray(),
      get:(...args)=>run(args).toArray()[0],
      iterate:(...args)=>run(args),
      run:(...args)=>{const cursor=run(args);cursor.toArray();return {changes:cursor.rowsWritten}}
    }
  }
}
