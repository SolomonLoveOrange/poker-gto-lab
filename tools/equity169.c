// Monte Carlo all-in preflop equity for every pair of the 169 starting-hand classes.
// Card = rank*4 + suit, rank 0..12 = 2..A. Class id = row*13 + col on the usual grid
// (row/col 0 = Ace). row==col pair, row<col suited, row>col offsuit.
// Usage: equity169 <samples_per_pair> <part> <nparts>  -> prints "a b equity" lines.
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>

static uint64_t rs = 88172645463325252ULL;
static inline uint64_t xr(void){ rs ^= rs << 13; rs ^= rs >> 7; rs ^= rs << 17; return rs; }
static inline int rnd(int n){ return (int)((xr() >> 11) % (uint64_t)n); }

static inline int straightTop(uint32_t m){
  for (int top = 12; top >= 4; top--) if (((m >> (top - 4)) & 0x1F) == 0x1F) return top + 1;
  if ((m & 0x100F) == 0x100F) return 4; // wheel, five-high
  return 0;
}
static inline uint32_t topN(uint32_t m, int n){
  uint32_t v = 0; int k = 0;
  for (int r = 12; r >= 0 && k < n; r--) if (m >> r & 1){ v = (v << 4) | (uint32_t)r; k++; }
  while (k < 5){ v <<= 4; k++; }
  return v;
}
static uint32_t eval7(const int *c){
  uint32_t sm[4] = {0,0,0,0}, all = 0; int cnt[13] = {0};
  for (int i = 0; i < 7; i++){ int r = c[i] >> 2, s = c[i] & 3; sm[s] |= 1u << r; cnt[r]++; all |= 1u << r; }
  for (int s = 0; s < 4; s++) if (__builtin_popcount(sm[s]) >= 5){
    int sf = straightTop(sm[s]);
    if (sf) return (8u << 20) | (uint32_t)(sf - 1) << 16;
    return (5u << 20) | topN(sm[s], 5);
  }
  int q = -1, t1 = -1, t2 = -1, p1 = -1, p2 = -1, p3 = -1;
  for (int r = 12; r >= 0; r--){
    if (cnt[r] == 4) q = r;
    else if (cnt[r] == 3){ if (t1 < 0) t1 = r; else if (t2 < 0) t2 = r; }
    else if (cnt[r] == 2){ if (p1 < 0) p1 = r; else if (p2 < 0) p2 = r; else if (p3 < 0) p3 = r; }
  }
  if (q >= 0){ uint32_t k = topN(all & ~(1u << q), 1); return (7u << 20) | (uint32_t)q << 16 | (k >> 4); }
  if (t1 >= 0 && (t2 >= 0 || p1 >= 0)){
    int pr = t2 > p1 ? t2 : p1; return (6u << 20) | (uint32_t)t1 << 16 | (uint32_t)pr << 12;
  }
  int st = straightTop(all);
  if (st) return (4u << 20) | (uint32_t)(st - 1) << 16;
  if (t1 >= 0){ uint32_t k = topN(all & ~(1u << t1), 2); return (3u << 20) | (uint32_t)t1 << 16 | (k >> 8); }
  if (p1 >= 0 && p2 >= 0){
    uint32_t k = topN(all & ~(1u << p1) & ~(1u << p2), 1);
    return (2u << 20) | (uint32_t)p1 << 16 | (uint32_t)p2 << 12 | (k >> 8);
  }
  if (p1 >= 0){ uint32_t k = topN(all & ~(1u << p1), 3); return (1u << 20) | (uint32_t)p1 << 16 | (k >> 4); }
  return topN(all, 5);
}

static int combos[169][16][2]; static int ncombo[169];
static void buildCombos(void){
  for (int row = 0; row < 13; row++) for (int col = 0; col < 13; col++){
    int id = row * 13 + col, n = 0;
    int hi = 12 - (row < col ? row : col), lo = 12 - (row < col ? col : row);
    if (row == col){
      for (int s1 = 0; s1 < 4; s1++) for (int s2 = s1 + 1; s2 < 4; s2++){ combos[id][n][0] = hi*4+s1; combos[id][n][1] = hi*4+s2; n++; }
    } else if (row < col){
      for (int s = 0; s < 4; s++){ combos[id][n][0] = hi*4+s; combos[id][n][1] = lo*4+s; n++; }
    } else {
      for (int s1 = 0; s1 < 4; s1++) for (int s2 = 0; s2 < 4; s2++) if (s1 != s2){ combos[id][n][0] = hi*4+s1; combos[id][n][1] = lo*4+s2; n++; }
    }
    ncombo[id] = n;
  }
}

int main(int argc, char **argv){
  long N = argc > 1 ? atol(argv[1]) : 20000; int part = argc > 2 ? atoi(argv[2]) : 0, nparts = argc > 3 ? atoi(argv[3]) : 1;
  rs ^= (uint64_t)(part + 1) * 0x9E3779B97F4A7C15ULL;
  buildCombos();
  int pairs[256][4]; int idx = 0;
  for (int a = 0; a < 169; a++) for (int b = a; b < 169; b++, idx++){
    if (idx % nparts != part) continue;
    int np = 0;
    for (int i = 0; i < ncombo[a]; i++) for (int j = 0; j < ncombo[b]; j++){
      int x0 = combos[a][i][0], x1 = combos[a][i][1], y0 = combos[b][j][0], y1 = combos[b][j][1];
      if (x0 == y0 || x0 == y1 || x1 == y0 || x1 == y1) continue;
      pairs[np][0] = x0; pairs[np][1] = x1; pairs[np][2] = y0; pairs[np][3] = y1; np++;
    }
    double win = 0;
    for (long s = 0; s < N; s++){
      int *p = pairs[rnd(np)];
      int deck[52], nd = 0;
      for (int c = 0; c < 52; c++) if (c != p[0] && c != p[1] && c != p[2] && c != p[3]) deck[nd++] = c;
      int h1[7] = {p[0], p[1]}, h2[7] = {p[2], p[3]};
      for (int k = 0; k < 5; k++){ int r = k + rnd(nd - k); int t = deck[k]; deck[k] = deck[r]; deck[r] = t; h1[2+k] = h2[2+k] = deck[k]; }
      uint32_t e1 = eval7(h1), e2 = eval7(h2);
      win += e1 > e2 ? 1.0 : e1 == e2 ? 0.5 : 0.0;
    }
    printf("%d %d %.5f\n", a, b, win / N);
  }
  return 0;
}
