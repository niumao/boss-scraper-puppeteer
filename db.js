const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database('./esf.db');

// db.serialize(function() {
//   // 价格 面积 单价 小区 楼层 县 城市 产权所属 产权类型 挂牌时间 抵押信息 更新时间
  // db.run("CREATE TABLE `esf` ( \
  //   `h_id`	INTEGER, \
  //   `price`	TEXT,  \
  //   `area`	TEXT,    \
  //   `unit_price`	TEXT,  \
  //   `community`	TEXT,   \
  //   `floor`	TEXT,    \
  //   `county`	TEXT,    \
  //   `town`	TEXT,    \
  //   `property`	TEXT,   \
  //   `type`	TEXT,    \
  //   `hang_at`	TEXT,   \
  //   `mortgage`	TEXT,   \
  //   `update_at`	TEXT   \
  // );");
// });

exports.insert_esf = function insert_esf(arr){
  const stmt = db.prepare("INSERT INTO esf (h_id, price, area, unit_price, community, floor, county, town, property, type, hang_at, mortgage, update_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
  stmt.run(arr)
  stmt.finalize()
}

exports.check_esf = function check_esf(h_id, fn){
  let sql = "select price from esf where h_id = ?"
  db.all(sql, [h_id], (err, rows)=>{
    fn(err, rows)
  })
}

exports.close_esf = function close_db(){
  db.close();
}
