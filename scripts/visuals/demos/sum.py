from manim import *
class Visualization(Scene):
 def construct(self):
  self.camera.background_color='#101b2d'
  title=Text('Pair two triangular sums into a rectangle',font_size=32).to_edge(UP,buff=.35)
  formula=Text('T = 1 + 2 + 3 + 4 + 5',font_size=28,color=TEAL_A).next_to(title,DOWN,buff=.3)
  dots=VGroup(*[Dot([-4+.52*c,1.2-.52*r,0],radius=.12,color=TEAL_A) for r in range(5) for c in range(r+1)])
  copy=dots.copy().set_color(GOLD_A).shift(RIGHT*5)
  self.add(title,formula);self.play(LaggedStart(*[FadeIn(d) for d in dots],lag_ratio=.04),run_time=1.2);self.wait(.5)
  self.play(FadeIn(copy),run_time=.5)
  left=[[-1.4+.52*c,1.2-.52*r,0] for r in range(5) for c in range(r+1)]
  right=[[-1.4+.52*c,1.2-.52*r,0] for r in range(5) for c in range(r+1,6)]
  self.play(*[d.animate.move_to(p) for d,p in zip(dots,left)],*[d.animate.move_to(p) for d,p in zip(copy,right)],run_time=2.5)
  rows=Text('5 rows',font_size=23).move_to([-3,0,0]);cols=Text('6 columns',font_size=23).move_to([-.1,-1.6,0])
  equation=Text('2T = 5 × 6    →    T = 15',font_size=30,color=YELLOW).move_to([0,-2.45,0])
  general=Text('For n rows:  1 + 2 + … + n = n(n + 1) / 2',font_size=24).to_edge(DOWN,buff=.35)
  self.play(FadeIn(rows),FadeIn(cols),Write(equation),run_time=1.1);self.play(FadeIn(general),run_time=.5);self.wait(1.3)
