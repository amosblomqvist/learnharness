from manim import *
class Visualization(Scene):
 def construct(self):
  self.camera.background_color='#101b2d'
  title=Text('Distributivity: regroup the same ten unit squares',font_size=31).to_edge(UP,buff=.35)
  equation=Text('2 × (3 + 2)',font_size=36).next_to(title,DOWN,buff=.35)
  cells=VGroup(*[Square(side_length=.8,stroke_width=2,stroke_color='#101b2d',fill_color=TEAL_A if c<3 else GOLD_A,fill_opacity=.9).move_to([-.8*2+c*.8,.4-r*.8,0]) for r in range(2) for c in range(5)])
  left=VGroup(*[cells[r*5+c] for r in range(2) for c in range(3)])
  right=VGroup(*[cells[r*5+c] for r in range(2) for c in range(3,5)])
  self.add(title,equation);self.play(LaggedStart(*[FadeIn(c) for c in cells],lag_ratio=.05),run_time=1)
  note=Text('Two rows, split into three columns and two columns.',font_size=24).to_edge(DOWN,buff=.65)
  self.play(FadeIn(note),run_time=.5);self.wait(.6)
  self.play(left.animate.shift(LEFT*.55),right.animate.shift(RIGHT*.55),run_time=2)
  l=Text('6 = 2 × 3',font_size=27,color=TEAL_A).next_to(left,DOWN,buff=.35)
  r=Text('4 = 2 × 2',font_size=27,color=GOLD_A).next_to(right,DOWN,buff=.35)
  replacement=Text('2 × 3 + 2 × 2 = 10',font_size=36).move_to(equation)
  self.play(Transform(equation,replacement),FadeIn(l),FadeIn(r),run_time=1)
  final=Text('No square is added or lost: a(b + c) = ab + ac.',font_size=25).move_to(note)
  self.play(Transform(note,final),run_time=.7);self.wait(1.5)
