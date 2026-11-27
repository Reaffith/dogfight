// 5. Node strips types but does not compile: an enum has runtime code, so it is rejected.
enum Kind {
  Ship = "ship",
  Bullet = "bullet",
}
console.log(Kind.Ship);
