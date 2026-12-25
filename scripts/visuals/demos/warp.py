from manim import *
import numpy as np
class Visualization(Scene):
 def construct(self):
  self.camera.background_color='#101b2d'
  title=Text('A nonlinear shear bends the grid',font_size=34).to_edge(UP,buff=.3)
  formula=Text('(x, y) → (x, y + 0.5 sin x)',font_size=26,color=TEAL_A).next_to(title,DOWN,buff=.2)
  plane=NumberPlane(x_range=[-3,3,1],y_range=[-2,2,1],x_length=9,y_length=4,background_line_style={'stroke_color':BLUE_D,'stroke_opacity':.65})
  patch=Polygon(plane.c2p(0,0),plane.c2p(1,0),plane.c2p(1,1),plane.c2p(0,1),color=TEAL_A,fill_opacity=.3)
  group=VGroup(plane,patch)
  plane.prepare_for_nonlinear_transform();patch.insert_n_curves(40)
  bottom=Text('Vertical strips shift; their heights and widths stay the same.',font_size=22).to_edge(DOWN,buff=.55)
  self.add(title,formula,bottom);self.play(Create(plane),FadeIn(patch),run_time=1)
  self.wait(.7)
  self.play(ApplyPointwiseFunction(lambda p:np.array([p[0],p[1]+.5*np.sin(p[0]/1.5),p[2]]),group),run_time=3)
  note=Text('Local area scale = 1, even though straight lines can bend.',font_size=22,color=YELLOW).next_to(bottom,UP,buff=.25)
  self.play(FadeIn(note),run_time=.6);self.wait(1.4)
