import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np
plt.rcParams.update({'font.size': 13, 'text.color': '#e8eef7', 'axes.labelcolor': '#e8eef7', 'xtick.color': '#c4d0e2', 'ytick.color': '#c4d0e2', 'axes.edgecolor': '#6e819b'})
fig, (ax, bx) = plt.subplots(1, 2, figsize=(12, 5.6), facecolor='#101b2d')
for a in (ax, bx):
    a.set_facecolor('#101b2d'); a.grid(alpha=.15, color='white')
x = np.linspace(-.2, 3.2, 300); a = 1.5; h = .8
ax.plot(x, x*x, color='#53d6c7', lw=3, label='f(x) = x²')
ax.plot(x, a*a+2*a*(x-a), color='#ffcd69', lw=2, label='tangent: slope 3')
ax.plot([a,a+h], [a*a,(a+h)**2], color='#ff8c85', lw=3, label='secant: slope 3 + h')
ax.scatter([a,a+h], [a*a,(a+h)**2], color=['#ffcd69','#ff8c85'], zorder=5)
ax.set(xlim=(-.2,3.2), ylim=(-1,10.5), xlabel='x', ylabel='f(x)', title='A local slope at x = 1.5')
ax.legend(facecolor='#1d2c43', labelcolor='#e8eef7', fontsize=11, loc='upper left')
hs=np.linspace(0,1,100)
bx.plot(hs,3+hs,color='#ff8c85',lw=3)
bx.axhline(3,color='#ffcd69',lw=2,ls='--')
bx.annotate('h → 0: slope → 3',xy=(.03,3.03),xytext=(.18,3.65),arrowprops={'arrowstyle':'->','color':'#e8eef7'},color='#e8eef7')
bx.set(xlim=(-.03,1.03),ylim=(2.9,4.1),xlabel='step h',ylabel='secant slope',title='(f(a+h) − f(a)) / h = 2a + h')
fig.suptitle('The derivative is the limit of nearby secant slopes',fontsize=19,fontweight='bold')
fig.text(.5,.035,'At a = 1.5, the slopes approach 2a = 3. A finite secant is not yet the tangent.',ha='center',fontsize=12)
fig.tight_layout(rect=(0,.09,1,.93));fig.savefig('visual.png',dpi=120,facecolor=fig.get_facecolor());plt.close(fig)
