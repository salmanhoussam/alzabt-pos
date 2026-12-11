import ast
import ctypes as C
import unittest
from pathlib import Path
import job_boundary as b

class Fake:
    def __init__(self):
        self.build = 20348; self.job = 44; self.live = False
        self.events = []; self.attributes = {}; self.fail = None
        self.limit_override = None; self.inherit = {101,102,103}
    def os_build(self): return self.build
    def create_job(self):
        self.live = True; self.events.append('create'); return self.job
    def set_limits(self, job, flags, count):
        self.limits = (flags,count); self.events.append('set')
    def read_limits(self, job): return self.limit_override or self.limits
    def inheritable(self, h): return h in self.inherit
    def allocate_attributes(self, count):
        a = (C.c_size_t * 16)(); self.attributes[C.addressof(a)] = (count,{})
        self.events.append(('allocate',count)); return a
    def add_attribute(self, a, key, values):
        if self.fail == key: raise b.BoundaryError('ATTRIBUTE_UPDATE')
        count, items = self.attributes[C.addressof(a)]
        if key in items or len(items) >= count: raise AssertionError('attribute capacity')
        items[key] = tuple(values); self.events.append(('attribute',key,tuple(values)))
    def delete_attributes(self, a):
        del self.attributes[C.addressof(a)]; self.events.append('delete')
    def close_job(self, job):
        if job != self.job or not self.live: raise AssertionError('not owned')
        if self.fail == 'close': raise b.BoundaryError('JOB_CLOSE')
        self.live = False; self.events.append('close')

class Tests(unittest.TestCase):
    def test_layout_x64(self):
        self.assertEqual(C.sizeof(b.HANDLE),8)
        self.assertEqual(C.sizeof(b.BasicLimits),64)
        self.assertEqual(C.sizeof(b.ExtendedLimits),144)
        self.assertEqual(C.sizeof(b.StartupInfo),104)
        self.assertEqual(C.sizeof(b.StartupInfoEx),112)
        self.assertEqual(b.StartupInfoEx.attributes.offset,104)
        self.assertEqual(C.sizeof(b.VersionInfo),276)
    def test_constants(self):
        self.assertEqual(b.JOB_FLAGS,0x2408)
        self.assertEqual(b.CREATION_FLAGS,0x80404)
        self.assertEqual(b.JOB_LIST,0x2000d)
        self.assertEqual(b.HANDLE_LIST,0x20002)
    def test_no_launcher_or_assignment_ast(self):
        tree=ast.parse(Path(b.__file__).read_text(encoding='utf8'))
        forbidden={'AssignProcessToJobObject','DuplicateHandle','CreateProcessW','CreateProcessAsUserW','ResumeThread','SetTokenInformation'}
        self.assertFalse(forbidden & {n.attr for n in ast.walk(tree) if isinstance(n,ast.Attribute)})
        self.assertFalse(forbidden & {n.id for n in ast.walk(tree) if isinstance(n,ast.Name)})
        self.assertFalse(forbidden & {n.value for n in ast.walk(tree) if isinstance(n,ast.Constant) and isinstance(n.value,str)})
    def test_old_build_refuses_before_job(self):
        a=Fake(); a.build=10000
        with self.assertRaisesRegex(b.BoundaryError,'PLATFORM_UNQUALIFIED'): b.JobBoundary(a,14393,4)
        self.assertEqual(a.events,[])
    def test_input_controls(self):
        for build,count in [(True,4),(1,4),(14393,True),(14393,0),(14393,257),(14393,1.0)]:
            with self.subTest(build=build,count=count):
                a=Fake()
                with self.assertRaisesRegex(b.BoundaryError,'JOB_POLICY_INPUT'): b.JobBoundary(a,build,count)
                self.assertEqual(a.events,[])
    def test_job_limits_mismatch(self):
        for flags,count in [(0x2408|0x800,4),(0x2408|0x1000,4),(0x408,4),(0x2408,5)]:
            with self.subTest(flags=flags,count=count):
                a=Fake(); a.limit_override=(flags,count)
                with self.assertRaisesRegex(b.BoundaryError,'JOB_POLICY'): b.JobBoundary(a,14393,4)
                self.assertFalse(a.live)
    def test_inherited_job_refused(self):
        a=Fake(); a.inherit.add(a.job)
        with self.assertRaisesRegex(b.BoundaryError,'JOB_POLICY'): b.JobBoundary(a,14393,4)
        self.assertFalse(a.live)
    def test_job_list_probe_failure(self):
        a=Fake(); a.fail=b.JOB_LIST
        with self.assertRaisesRegex(b.BoundaryError,'ATTRIBUTE_UPDATE'): b.JobBoundary(a,14393,4)
        self.assertFalse(a.live); self.assertEqual(a.attributes,{})
    def test_exact_startup_and_cleanup(self):
        a=Fake()
        with b.JobBoundary(a,14393,4) as owner:
            self.assertEqual(a.attributes,{})
            s=owner.build_startup(101,102,103)
            self.assertEqual(s.startup.cb,112); self.assertEqual(s.startup.desktop,'winsta0\\default')
            self.assertEqual(s.startup.flags,0x100)
            self.assertEqual((s.startup.stdin,s.startup.stdout,s.startup.stderr),(101,102,103))
            self.assertEqual(a.attributes[s.attributes],(2,{b.JOB_LIST:(44,),b.HANDLE_LIST:(101,102,103)}))
        self.assertFalse(a.live); self.assertEqual(a.attributes,{})
        self.assertEqual(a.events[-2:],['delete','close'])
    def test_bad_stdio_refused(self):
        for handles in [(101,101,103),(44,102,103),(0,102,103),(-1,102,103),(True,102,103),(101,102,104)]:
            with self.subTest(handles=handles):
                a=Fake(); o=b.JobBoundary(a,14393,4)
                with self.assertRaises(b.BoundaryError): o.build_startup(*handles)
                self.assertFalse(a.live); self.assertEqual(a.attributes,{})
    def test_second_attribute_failure_releases_job(self):
        a=Fake(); o=b.JobBoundary(a,14393,4); a.fail=b.HANDLE_LIST
        with self.assertRaisesRegex(b.BoundaryError,'ATTRIBUTE_UPDATE'): o.build_startup(101,102,103)
        self.assertFalse(a.live); self.assertEqual(a.attributes,{})
    def test_single_use(self):
        a=Fake()
        with b.JobBoundary(a,14393,4) as o:
            o.build_startup(101,102,103)
            with self.assertRaisesRegex(b.BoundaryError,'BOUNDARY_SINGLE_USE'): o.build_startup(101,102,103)
        o.close(); self.assertEqual(a.events.count('close'),1)
    def test_close_failure_not_silent(self):
        a=Fake(); o=b.JobBoundary(a,14393,4); o.build_startup(101,102,103); a.fail='close'
        with self.assertRaisesRegex(b.BoundaryError,'BOUNDARY_CLEANUP_UNCONFIRMED'): o.close()
        self.assertTrue(a.live); self.assertEqual(a.attributes,{})
        a.fail=None; o.close(); self.assertFalse(a.live)

if __name__=='__main__': unittest.main()
