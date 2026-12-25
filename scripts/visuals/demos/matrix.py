from manim import *
import numpy as np
class Visualization(Scene):
 def construct(self):
  self.camera.background_color='#101b2d'
  title=Text('A matrix moves every point by the same rule',font_size=32).to_edge(UP,buff=.35)
  formula=Text('A = [[2, 1], [0, 1]]     (x, y) → (2x + y, y)',font_size=25,color=TEAL_A).next_to(title,DOWN,buff=.3)
  origin=np.array([-2,-1.1,0]);scale=1.65
  def point(x,y):return origin+scale*np.array([x,y,0])
  plane=NumberPlane(x_range=[-1,4,1],y_range=[-1,2,1],x_length=8.25,y_length=4.95,background_line_style={'stroke_color':BLUE_E,'stroke_opacity':.4}).shift(origin-NumberPlane(x_range=[-1,4,1],y_range=[-1,2,1],x_length=8.25,y_length=4.95).c2p(0,0))
  tiles=VGroup(*[Polygon(point(x,y),point(x+.5,y),point(x+.5,y+.5),point(x,y+.5),fill_color=TEAL_A if x==0 else GOLD_A,fill_opacity=.5,stroke_color=WHITE,stroke_width=2) for x in [0,.5] for y in [0,.5]])
  e1=Arrow(point(0,0),point(1,0),buff=0,color=TEAL_A);e2=Arrow(point(0,0),point(0,1),buff=0,color=GOLD_A)
  label=Text('Unit square: area 1',font_size=27).move_to([0,-2.5,0])
  self.add(title,formula,plane);self.play(FadeIn(tiles),GrowArrow(e1),GrowArrow(e2),Write(label),run_time=1.2);self.wait(.6)
  def transform(p):
   v=(p-origin)/scale
   return point(2*v[0]+v[1],v[1])
  self.play(ApplyPointwiseFunction(transform,tiles),Transform(e1,Arrow(point(0,0),point(2,0),buff=0,color=TEAL_A)),Transform(e2,Arrow(point(0,0),point(1,1),buff=0,color=GOLD_A)),run_time=2.7)
  final=Text('Parallelogram: area 2     det(A) = 2 × 1 − 0 × 1 = 2',font_size=25).move_to(label)
  self.play(Transform(label,final),run_time=.8)
  self.play(FadeIn(Text('The determinant is the signed area scale.',font_size=23,color=YELLOW).to_edge(DOWN,buff=.3)),run_time=.6);self.wait(1.3)
