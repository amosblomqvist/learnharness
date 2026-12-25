/** Original, scripted proposal lessons. These are not recorded learner sessions. */
export const lessons = [
 { id:'derivative', title:'From secant to tangent', renderer:'matplotlib', file:'derivative.py',
 description:'Compare the secant slopes of x squared near x equals 1.5 with its tangent slope.',
 text:'For $f(x)=x^2$, the slope between $a$ and $a+h$ is $((a+h)^2-a^2)/h=2a+h$. At $a=1.5$, this is $3+h$. Shrinking the step makes the secant approach the tangent: the derivative is $f\'(1.5)=3$.\n\nThe important distinction is between a finite average rate and a limiting local rate. The plot places both pictures side by side.' },
 { id:'warp', title:'A grid can bend without changing area', renderer:'manim', file:'warp.py',
 description:'Warp a coordinate grid with the nonlinear shear mapping x y to x and y plus half sine x.',
 text:'Consider $F(x,y)=(x,y+\\tfrac12\\sin x)$. Each vertical strip slides up or down by an amount determined by $x$. Its width and vertical lengths stay unchanged.\n\nThe Jacobian is $\\begin{pmatrix}1&0\\\\\\tfrac12\\cos x&1\\end{pmatrix}$, with determinant $1$. The animation makes this local area preservation visible even while horizontal grid lines bend.' },
 { id:'sum', title:'A triangular sum becomes a rectangle', renderer:'manim', file:'sum.py',
 description:'Rearrange two copies of one plus two plus three plus four plus five dots into a five by six rectangle.',
 text:'Let $T_n=1+2+\\cdots+n$. Arrange the terms as rows of dots. A second copy fits into the empty half of an $n$ by $(n+1)$ rectangle.\n\nEvery dot is counted once in the doubled arrangement, so $2T_n=n(n+1)$ and $T_n=n(n+1)/2$. With five rows, two copies of fifteen dots fill a five by six rectangle.' },
 { id:'distributivity', title:'Distributivity keeps every unit square', renderer:'manim', file:'distributivity.py',
 description:'Split a two by five rectangle into two by three and two by two groups while keeping the same ten unit squares.',
 text:'The product $2(3+2)$ counts two rows of five unit squares. Partition each row after its third square. The two resulting groups contain $2\\cdot3$ and $2\\cdot2$ squares.\n\nMoving the groups apart changes their position, not their total area. This is the geometric content of $a(b+c)=ab+ac$: distributing multiplication counts the same whole in parts.' },
 { id:'matrix', title:'A determinant measures area scale', renderer:'manim', file:'matrix.py',
 description:'Transform a unit square by the matrix two one zero one and show its area doubling into a parallelogram.',
 text:'The columns of $A=\\begin{pmatrix}2&1\\\\0&1\\end{pmatrix}$ tell us where the basis vectors go: $(1,0)$ becomes $(2,0)$ and $(0,1)$ becomes $(1,1)$. Every other point follows by the same linear rule.\n\nA unit square becomes a parallelogram with base two and height one. Its area is two, matching $\\det A=2$. The colored pieces move continuously, so the area change is tied to the transformation rather than a new drawing.' },
];
