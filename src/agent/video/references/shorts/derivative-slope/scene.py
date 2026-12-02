def f(x):
    return x * x


class Scene1_SlopeAtAPoint(BeatScene):
    def construct(self):
        C_CURVE, C_SEC, C_DER = LEGEND["y = x²"], LEGEND["rise/run"], LEGEND["f'(1)"]

        # ---- frame 0: the title over the empty stage ----
        title = CText("The derivative", font_size=64)
        sub = CText("how steep is a curve at one point?", font_size=40, color=GREY_B)
        head = VGroup(title, sub).arrange(DOWN, buff=0.25)
        place(head, "top")
        self.add(head)

        # ---- the one visual: axes, the curve, a fixed point and a sliding one ----
        # One unit is the same length on both axes, with a tick at every unit on both, so a slope
        # looks as steep as its number says.
        u = 2.2
        axes = Axes(
            x_range=[0, 3, 1], y_range=[0, 3, 1], x_length=3 * u, y_length=3 * u,
            axis_config={"color": GREY_B, "stroke_width": 2}, tips=False,
        )
        axes.shift(np.array([-3.1, -3.3, 0]) - axes.c2p(0, 0))
        nums = VGroup(
            *[MathTex(str(k), font_size=40, color=GREY_B).next_to(axes.c2p(k, 0), DOWN, buff=0.2) for k in (1, 2, 3)],
            *[MathTex(str(k), font_size=40, color=GREY_B).next_to(axes.c2p(0, k), LEFT, buff=0.2) for k in (1, 2, 3)],
        )
        curve = axes.plot(f, x_range=[0, 1.72], color=C_CURVE, stroke_width=3)

        seg = "s1_seg1"
        self.beat(seg, "CURVE", Create(axes), FadeIn(nums), Create(curve), run_time=1.5)

        a = axes.c2p(1, f(1))
        dot_a = Dot(a, radius=0.1, color=WHITE)
        self.beat(seg, "POINT", FadeIn(dot_a, scale=0.5))

        xb = ValueTracker(1.5)
        dot_b = always_redraw(lambda: Dot(axes.c2p(xb.get_value(), f(xb.get_value())), radius=0.1, color=WHITE))

        def secant():
            b = axes.c2p(xb.get_value(), f(xb.get_value()))
            d = (b - a) / np.linalg.norm(b - a)
            return Line(a - 0.4 * d, b + 0.25 * d, color=C_SEC, stroke_width=3)

        line = always_redraw(secant)
        h0 = MathTex(r"{\text{rise} \over \text{run}}", font_size=56, color=C_SEC)
        place(h0, "top")
        self.beat(seg, "SECANT", FadeIn(dot_b, scale=0.5), Create(line), header_to(head, h0), run_time=1)

        def header(rise, run, slope):
            h = MathTex(r"{\text{rise} \over \text{run}}", "=", r"{" + rise + r" \over " + run + r"}", "=", slope, font_size=56)
            h[0].set_color(C_SEC)
            h[4].set_color(C_SEC)
            return place(h, "top")

        b = axes.c2p(1.5, f(1.5))
        corner = np.array([b[0], a[1], 0])
        run_leg = DashedLine(a, corner, color=GREY_B, stroke_width=2)
        rise_leg = DashedLine(corner, b, color=GREY_B, stroke_width=2)
        run_lbl = MathTex("0.5", font_size=40, color=GREY_B).next_to(run_leg, DOWN, buff=0.15)
        rise_lbl = MathTex("1.25", font_size=40, color=GREY_B).next_to(rise_leg, RIGHT, buff=0.2)
        h1 = header("1.25", "0.5", "2.5")
        self.beat(seg, "FIRST", Create(run_leg), Create(rise_leg), FadeIn(run_lbl), FadeIn(rise_lbl), header_to(h0, h1))
        self.end_segment(seg)

        # ---- slide the second point in ----
        seg = "s1_seg2"
        self.beat(seg, "SLIDE", FadeOut(run_leg), FadeOut(rise_leg), FadeOut(run_lbl), FadeOut(rise_lbl))
        self.flow(seg, "TWO_TWO", sweep(xb, 1.2))
        h3 = header("0.44", "0.2", "2.2")
        self.beat(seg, "TWO_TWO", header_to(h1, h3))
        self.flow(seg, "TWO_ONE", sweep(xb, 1.1))
        h4 = header("0.21", "0.1", "2.1")
        self.beat(seg, "TWO_ONE", header_to(h3, h4))

        # Up close the curve is almost straight: a ring on the point and a magnified copy of what it
        # holds, in the graph's empty lower right (the graph stays put, so everything stays in the safe zone).
        ring = Circle(radius=0.3, color=YELLOW, stroke_width=2).move_to(a)
        piece = VGroup(
            axes.plot(f, x_range=[0.93, 1.07], color=C_CURVE, stroke_width=3),
            Line(axes.c2p(0.93, 1 + 2.1 * -0.07), axes.c2p(1.07, 1 + 2.1 * 0.07), color=C_SEC, stroke_width=3),
            Dot(a, radius=0.03, color=WHITE),
        )
        lens = Circle(radius=1.05, color=YELLOW, stroke_width=2).move_to(axes.c2p(2.35, 0.75))
        piece.scale(2.6, about_point=a).move_to(lens)
        self.beat(seg, "ZOOM", Create(ring), Create(lens), FadeIn(piece, scale=0.25), run_time=1.2)
        self.end_segment(seg)

        # ---- the points meet: the touching line and its name ----
        seg = "s1_seg3"
        ans = MathTex(r"\text{slope}", "=", "2", font_size=56)
        ans[0].set_color(C_DER)
        place(ans, "top")
        self.beat(seg, "ANSWER", FadeOut(ring), FadeOut(lens), FadeOut(piece))
        self.play(sweep(xb, 1.001, run_time=1.5))

        tangent = Line(axes.c2p(0.55, 2 * 0.55 - 1), axes.c2p(1.9, 2 * 1.9 - 1), color=C_DER, stroke_width=3)
        line.clear_updaters()
        slope_lbl = label(tangent, "slope 2", direction=RIGHT, color=C_DER).shift(DOWN * 0.6)
        self.beat(seg, "TANGENT", ReplacementTransform(line, tangent), FadeOut(dot_b), FadeIn(slope_lbl, shift=0.25 * DOWN), header_to(h4, ans))

        # Only now, as the narration names it, does the slope get its symbol.
        der = MathTex("f'(1)", "=", "2", font_size=56)
        der[0].set_color(C_DER)
        box = SurroundingRectangle(der, color=YELLOW, buff=0.15, stroke_width=2)
        name = CText("derivative", font_size=44).next_to(box, RIGHT, buff=0.3)
        VGroup(der, box, name).move_to(zone("top").center)
        self.beat(seg, "NAME", header_to(ans, der), Create(box), FadeIn(name, shift=0.25 * DOWN))
        self.end_segment(seg)
